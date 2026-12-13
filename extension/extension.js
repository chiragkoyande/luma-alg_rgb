
import GObject from "gi://GObject";
import GLib from "gi://GLib";
import Gio from "gi://Gio";
import St from "gi://St";

import {
    Extension,
    gettext as _,
} from "resource:///org/gnome/shell/extensions/extension.js";

import * as Main from "resource:///org/gnome/shell/ui/main.js";
import * as PanelMenu from "resource:///org/gnome/shell/ui/panelMenu.js";
import * as PopupMenu from "resource:///org/gnome/shell/ui/popupMenu.js";
import * as Slider from "resource:///org/gnome/shell/ui/slider.js";

const LOG_PREFIX = "[ALG RGB]";
const CLI_NAME = "alg-rgb";

const MAX_BRIGHTNESS = 4;
const COLOR_DEBOUNCE_MS = 180;

const COLORS = [
    { name: "Red", hex: "#ff3b30" },
    { name: "Orange", hex: "#ff7f00" },
    { name: "Yellow", hex: "#ffd60a" },
    { name: "Lime", hex: "#7fff00" },
    { name: "Green", hex: "#00ff46" },
    { name: "Cyan", hex: "#00ffc8" },
    { name: "Ice", hex: "#22d3ee" },
    { name: "Light blue", hex: "#007fc8" },
    { name: "Blue", hex: "#2962ff" },
    { name: "Violet", hex: "#7c4dff" },
    { name: "Magenta", hex: "#ff00c8" },
    { name: "Pink", hex: "#ff007f" },
    { name: "Flesh", hex: "#ff7f3f" },
    { name: "Bluish white", hex: "#3f7f7f" },
    { name: "White", hex: "#ffffff" },
    { name: "Off", hex: "#000000" },
];

const EFFECTS = [
    { id: "none", label: "Static" },
    { id: "random", label: "Random" },
    { id: "flash", label: "Flash" },
    { id: "tempo", label: "Tempo" },
    { id: "dance", label: "Dance" },
    { id: "wave", label: "Wave" },
    { id: "cycle", label: "Cycle" },
    { id: "breath", label: "Breath" },
];

const EFFECT_LABELS = Object.fromEntries(
    EFFECTS.map(effect => [effect.id, effect.label])
);


// --------------------------------------------------
// Utility functions
// --------------------------------------------------

function findCli() {
    const candidates = [
        "/usr/local/bin/alg-rgb",
        GLib.find_program_in_path(CLI_NAME),
        "/usr/bin/alg-rgb",
    ].filter(Boolean);

    return candidates.find(path =>
        GLib.file_test(path, GLib.FileTest.IS_EXECUTABLE)
    ) ?? null;
}

function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

function rgbToHex(r, g, b) {
    return "#" + [r, g, b]
        .map(value =>
            Math.round(value)
                .toString(16)
                .padStart(2, "0")
        )
        .join("");
}

function hexToRgb(hex) {
    const match = /^#?([0-9a-f]{6})$/i.exec(hex);

    if (!match)
        return null;

    const value = match[1];

    return [
        parseInt(value.substring(0, 2), 16),
        parseInt(value.substring(2, 4), 16),
        parseInt(value.substring(4, 6), 16),
    ];
}


// --------------------------------------------------
// Main Indicator
// --------------------------------------------------

const Indicator = GObject.registerClass(
class Indicator extends PanelMenu.Button {

    _init() {
        super._init(0.0, _("ALG RGB"));

        this._cli = findCli();

        this._state = null;
        this._syncing = false;
        this._destroyed = false;

        this._sliderTimer = 0;
        this._refreshTimer = 0;
        this._colorTimer = 0;

        this._colorButtons = [];

        this.add_child(
            new St.Icon({
                icon_name: "input-keyboard-symbolic",
                style_class: "system-status-icon",
            })
        );

        this._buildMenu();
        this._refreshStatus();
    }


    // --------------------------------------------------
    // Menu
    // --------------------------------------------------

    _buildMenu() {
        const title = new PopupMenu.PopupMenuItem(
            _("ALG RGB")
        );

        title.setSensitive(false);
        title.add_style_class_name("alg-menu-title");

        this.menu.addMenuItem(title);

        this._statusLabel = new St.Label({
            text: this._cli
                ? _("Checking keyboard…")
                : _("alg-rgb CLI not found"),
            style_class: "alg-status",
            x_expand: true,
        });

        const statusItem = new PopupMenu.PopupBaseMenuItem({
            reactive: false,
            can_focus: false,
        });

        statusItem.add_style_class_name("alg-status-item");
        statusItem.add_child(this._statusLabel);

        this.menu.addMenuItem(statusItem);

        this.menu.addMenuItem(
            new PopupMenu.PopupSeparatorMenuItem()
        );

        this._buildColorGrid();

        this.menu.addMenuItem(
            new PopupMenu.PopupSeparatorMenuItem()
        );

        this._buildCustomColorPicker();

        this.menu.addMenuItem(
            new PopupMenu.PopupSeparatorMenuItem()
        );

        this._buildBrightnessControl();
        this._buildEffectMenu();

        this.menu.addMenuItem(
            new PopupMenu.PopupSeparatorMenuItem()
        );

        this._buildActions();

        if (!this._cli) {
            this._setError(
                _("Install alg-rgb to control the keyboard")
            );
        }
    }


    // --------------------------------------------------
    // Preset colors
    // --------------------------------------------------

    _buildColorGrid() {
        const item = new PopupMenu.PopupBaseMenuItem({
            reactive: false,
            can_focus: false,
        });

        item.add_style_class_name("alg-section-item");

        const container = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            style_class: "alg-color-grid",
        });

        COLORS.forEach((color, index) => {
            if (index % 4 === 0) {
                this._currentRow = new St.BoxLayout({
                    x_expand: true,
                    style_class: "alg-color-row",
                });

                container.add_child(this._currentRow);
            }

            const button = new St.Button({
                style_class: "alg-color-button",
                reactive: true,
                can_focus: true,
                track_hover: true,
            });

            button.set_style(
                `background-color: ${color.hex};`
            );

            button.accessible_name = color.name;
            button._algHex = color.hex;

            button.connect("clicked", () => {
                this._applyColor(color.hex);
            });

            this._colorButtons.push(button);

            this._currentRow.add_child(button);
        });

        item.add_child(container);
        this.menu.addMenuItem(item);

        this._currentRow = null;
    }


    // --------------------------------------------------
    // Custom RGB color picker
    // --------------------------------------------------

    _buildCustomColorPicker() {
        const item = new PopupMenu.PopupBaseMenuItem({
            reactive: false,
            can_focus: false,
        });

        item.add_style_class_name("alg-section-item");

        const box = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            style_class: "alg-picker-box",
        });

        const heading = new St.Label({
            text: _("CUSTOM COLOR"),
            style_class: "alg-section-title",
        });

        box.add_child(heading);

        this._colorPreview = new St.Widget({
            style_class: "alg-color-preview",
            height: 32,
            x_expand: true,
        });

        this._pickerHex = "#ff3b30";

        this._updateColorPreview(this._pickerHex);

        box.add_child(this._colorPreview);

        // RGB sliders

        this._redSlider = this._createColorChannel(
            box,
            _("Red"),
            1.0
        );

        this._greenSlider = this._createColorChannel(
            box,
            _("Green"),
            0.23
        );

        this._blueSlider = this._createColorChannel(
            box,
            _("Blue"),
            0.19
        );

        // HEX input

        const hexRow = new St.BoxLayout({
            x_expand: true,
            style_class: "alg-hex-row",
        });

        const hexLabel = new St.Label({
            text: _("HEX"),
            style_class: "alg-hex-label",
            y_align: 2,
        });

        hexRow.add_child(hexLabel);

        this._hexEntry = new St.Entry({
            text: this._pickerHex,
            hint_text: "#RRGGBB",
            x_expand: true,
            style_class: "alg-hex-entry",
        });

        hexRow.add_child(this._hexEntry);
        box.add_child(hexRow);

        // Apply button

        const applyButton = new St.Button({
            label: _("Apply Custom Color"),
            style_class: "alg-apply-button",
            x_expand: true,
            can_focus: true,
        });

        applyButton.connect("clicked", () => {
            const hex = this._hexEntry.get_text().trim();
            const rgb = hexToRgb(hex);

            if (!rgb) {
                this._setError(
                    _("Invalid color. Use #RRGGBB format.")
                );
                return;
            }

            this._pickerHex = rgbToHex(...rgb);

            this._updateColorPreview(this._pickerHex);
            this._applyColor(this._pickerHex);
        });

        box.add_child(applyButton);

        item.add_child(box);
        this.menu.addMenuItem(item);

        // HEX synchronization

        this._hexEntry.clutter_text.connect(
            "text-changed",
            () => {
                if (this._syncing)
                    return;

                const rgb = hexToRgb(
                    this._hexEntry.get_text()
                );

                if (!rgb)
                    return;

                const hex = rgbToHex(...rgb);

                this._pickerHex = hex;

                this._syncing = true;

                this._redSlider.value = rgb[0] / 255;
                this._greenSlider.value = rgb[1] / 255;
                this._blueSlider.value = rgb[2] / 255;

                this._syncing = false;

                this._updateColorPreview(hex);
                this._scheduleColorApply();
            }
        );
    }


    // --------------------------------------------------
    // RGB channel
    // --------------------------------------------------

    _createColorChannel(parent, name, initialValue) {
        const row = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            style_class: "alg-channel-row",
        });

        const label = new St.Label({
            text: name,
            style_class: "alg-channel-label",
        });

        row.add_child(label);

        const slider = new Slider.Slider(initialValue);

        slider.x_expand = true;
        slider.add_style_class_name("alg-channel-slider");

        slider.connect("notify::value", () => {
            if (this._syncing)
                return;

            this._updatePickerFromSliders();
        });

        row.add_child(slider);
        parent.add_child(row);

        return slider;
    }


    // --------------------------------------------------
    // RGB sliders -> HEX
    // --------------------------------------------------

    _updatePickerFromSliders() {
        if (this._syncing)
            return;

        const hex = rgbToHex(
            this._redSlider.value * 255,
            this._greenSlider.value * 255,
            this._blueSlider.value * 255
        );

        this._pickerHex = hex;

        this._updateColorPreview(hex);

        this._syncing = true;
        this._hexEntry.set_text(hex);
        this._syncing = false;

        this._scheduleColorApply();
    }


    // --------------------------------------------------
    // Color preview
    // --------------------------------------------------

    _updateColorPreview(hex) {
        this._colorPreview.set_style(
            `background-color: ${hex}; border-radius: 7px;`
        );
    }


    // --------------------------------------------------
    // Debounced live color application
    // --------------------------------------------------

    _scheduleColorApply() {
        if (this._syncing || this._destroyed)
            return;

        if (this._colorTimer) {
            GLib.source_remove(this._colorTimer);
            this._colorTimer = 0;
        }

        this._colorTimer = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            COLOR_DEBOUNCE_MS,
            () => {
                this._colorTimer = 0;

                if (!this._destroyed)
                    this._applyColor(this._pickerHex);

                return GLib.SOURCE_REMOVE;
            }
        );
    }


    // --------------------------------------------------
    // Brightness control
    // --------------------------------------------------

    _buildBrightnessControl() {
        const item = new PopupMenu.PopupBaseMenuItem({
            reactive: false,
            can_focus: false,
        });

        item.add_style_class_name("alg-section-item");

        const box = new St.BoxLayout({
            vertical: true,
            x_expand: true,
            style_class: "alg-slider-box",
        });

        this._brightnessLabel = new St.Label({
            text: _("Brightness: 3"),
            style_class: "alg-slider-label",
        });

        box.add_child(this._brightnessLabel);

        this._slider = new Slider.Slider(
            3 / MAX_BRIGHTNESS
        );

        this._slider.x_expand = true;

        this._slider.connect(
            "notify::value",
            () => this._onSliderChanged()
        );

        box.add_child(this._slider);

        item.add_child(box);
        this.menu.addMenuItem(item);
    }


    // --------------------------------------------------
    // Effects
    // --------------------------------------------------

    _buildEffectMenu() {
        this._effectMenu = new PopupMenu.PopupSubMenuMenuItem(
            _("Effect: Static")
        );

        this.menu.addMenuItem(this._effectMenu);

        EFFECTS.forEach(effect => {
            const item = new PopupMenu.PopupMenuItem(
                _(effect.label)
            );

            item.connect("activate", () => {
                this._applyEffect(effect.id);
            });

            this._effectMenu.menu.addMenuItem(item);
        });
    }


    // --------------------------------------------------
    // Actions
    // --------------------------------------------------

    _buildActions() {
        this._powerItem = new PopupMenu.PopupMenuItem(
            _("Turn Off")
        );

        this._powerItem.connect("activate", () => {
            this._togglePower();
        });

        this.menu.addMenuItem(this._powerItem);

        const refreshItem = new PopupMenu.PopupMenuItem(
            _("Refresh status")
        );

        refreshItem.connect("activate", () => {
            this._refreshStatus();
        });

        this.menu.addMenuItem(refreshItem);
    }


    // --------------------------------------------------
    // Status messages
    // --------------------------------------------------

    _setStatus(text) {
        this._statusLabel.text = text;

        this._statusLabel.remove_style_class_name(
            "alg-error"
        );
    }


    _setError(text) {
        this._statusLabel.text =
            text.length > 100
                ? `${text.slice(0, 97)}…`
                : text;

        this._statusLabel.add_style_class_name(
            "alg-error"
        );
    }


    // --------------------------------------------------
    // CLI execution
    // --------------------------------------------------

    _run(args, onSuccess) {
        if (this._destroyed)
            return;

        if (!this._cli) {
            this._setError(
                _("alg-rgb CLI not found")
            );
            return;
        }

        try {
            const proc = Gio.Subprocess.new(
                args,
                Gio.SubprocessFlags.STDOUT_PIPE |
                Gio.SubprocessFlags.STDERR_PIPE
            );

            proc.communicate_utf8_async(
                null,
                null,
                (subprocess, result) => {
                    if (this._destroyed)
                        return;

                    try {
                        const [ok, stdout, stderr] =
                            subprocess.communicate_utf8_finish(result);

                        if (!ok || !subprocess.get_successful()) {
                            const message = stderr.trim() ||
                                _("Command failed");

                            this._setError(message);
                            return;
                        }

                        onSuccess(stdout.trim());

                    } catch (error) {
                        this._setError(error.message);
                    }
                }
            );

        } catch (error) {
            this._setError(error.message);
        }
    }


    // --------------------------------------------------
    // Execute command
    // --------------------------------------------------

    _command(args, pendingText) {
        if (!this._cli) {
            this._setError(
                _("alg-rgb CLI not found")
            );
            return;
        }

        if (pendingText)
            this._setStatus(pendingText);

        this._run(args, () => {
            this._setStatus(_("Applied"));

            if (this._refreshTimer) {
                GLib.source_remove(this._refreshTimer);
                this._refreshTimer = 0;
            }

            this._refreshTimer = GLib.timeout_add(
                GLib.PRIORITY_DEFAULT,
                300,
                () => {
                    this._refreshTimer = 0;
                    this._refreshStatus();

                    return GLib.SOURCE_REMOVE;
                }
            );
        });
    }


    // --------------------------------------------------
    // Hardware status
    // --------------------------------------------------

    _refreshStatus() {
        if (this._destroyed || !this._cli)
            return;

        this._run(
            [this._cli, "status", "--json"],
            stdout => {
                try {
                    const data = JSON.parse(stdout);

                    if (!data.ok) {
                        throw new Error(
                            data.error || _("Keyboard unavailable")
                        );
                    }

                    this._applyState(data);

                } catch (error) {
                    this._setError(error.message);
                }
            }
        );
    }


    // --------------------------------------------------
    // Apply hardware state
    // --------------------------------------------------

    _applyState(data) {
        this._state = data;

        this._syncing = true;

        const brightness = clamp(
            Number(data.brightness) || 0,
            0,
            MAX_BRIGHTNESS
        );

        this._slider.value =
            brightness / MAX_BRIGHTNESS;

        this._syncing = false;

        this._brightnessLabel.text = _(
            "Brightness: %d"
        ).format(brightness);

        this._powerItem.label.text =
            data.power === "on"
                ? _("Turn Off")
                : _("Turn On");

        const effect = data.effect || "none";

        this._effectMenu.label.text = _(
            "Effect: %s"
        ).format(
            EFFECT_LABELS[effect] || _("Static")
        );

        const color = data.color || "#ffffff";

        this._selectColor(color);

        const rgb = hexToRgb(color);

        if (rgb) {
            this._pickerHex = rgbToHex(...rgb);

            this._syncing = true;

            this._redSlider.value = rgb[0] / 255;
            this._greenSlider.value = rgb[1] / 255;
            this._blueSlider.value = rgb[2] / 255;

            this._hexEntry.set_text(this._pickerHex);

            this._syncing = false;

            this._updateColorPreview(this._pickerHex);
        }

        this._setStatus(
            _("%s · %s · %d/%d").format(
                data.power === "on" ? _("On") : _("Off"),
                String(color).toUpperCase(),
                brightness,
                MAX_BRIGHTNESS
            )
        );
    }


    // --------------------------------------------------
    // Select preset color
    // --------------------------------------------------

    _selectColor(hex) {
        const wanted = String(hex).toLowerCase();

        for (const button of this._colorButtons) {
            button.remove_style_class_name("selected");

            if (button._algHex.toLowerCase() === wanted) {
                button.add_style_class_name("selected");
            }
        }
    }


    // --------------------------------------------------
    // Apply color
    // --------------------------------------------------

    _applyColor(hex) {
        const rgb = hexToRgb(hex);

        if (!rgb) {
            this._setError(
                _("Invalid color. Use #RRGGBB format.")
            );
            return;
        }

        hex = rgbToHex(...rgb);

        const brightness = clamp(
            Number(this._state?.brightness ?? 3),
            0,
            MAX_BRIGHTNESS
        );

        const zone = this._state?.zone || "main";

        this._command(
            [
                this._cli,
                "color",
                hex,
                String(brightness),
                "--zone",
                zone,
            ],
            _("Applying %s…").format(
                hex.toUpperCase()
            )
        );
    }


    // --------------------------------------------------
    // Brightness slider
    // --------------------------------------------------

    _onSliderChanged() {
        if (this._syncing)
            return;

        const level = Math.round(
            this._slider.value * MAX_BRIGHTNESS
        );

        this._brightnessLabel.text = _(
            "Brightness: %d"
        ).format(level);

        if (this._sliderTimer) {
            GLib.source_remove(this._sliderTimer);
            this._sliderTimer = 0;
        }

        this._sliderTimer = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            180,
            () => {
                this._sliderTimer = 0;

                this._command(
                    [
                        this._cli,
                        "brightness",
                        String(level),
                    ],
                    _("Setting brightness…")
                );

                return GLib.SOURCE_REMOVE;
            }
        );
    }


    // --------------------------------------------------
    // Apply effect
    // --------------------------------------------------

    _applyEffect(effect) {
        this._command(
            [this._cli, "effect", effect],
            _("Applying effect…")
        );
    }


    // --------------------------------------------------
    // Power
    // --------------------------------------------------

    _togglePower() {
        const on = this._state?.power !== "on";

        this._command(
            [
                this._cli,
                on ? "on" : "off",
            ],
            on ? _("Turning on…") : _("Turning off…")
        );
    }


    // --------------------------------------------------
    // Cleanup
    // --------------------------------------------------

    destroy() {
        this._destroyed = true;

        for (const timer of [
            this._sliderTimer,
            this._refreshTimer,
            this._colorTimer,
        ]) {
            if (timer)
                GLib.source_remove(timer);
        }

        this._sliderTimer = 0;
        this._refreshTimer = 0;
        this._colorTimer = 0;

        console.log(
            `${LOG_PREFIX} Indicator destroyed`
        );

        super.destroy();
    }
});


// --------------------------------------------------
// GNOME Extension entry point
// --------------------------------------------------

export default class AlgRgbExtension extends Extension {

    enable() {
        console.log(
            `${LOG_PREFIX} Enabled`
        );

        this._indicator = new Indicator();

        Main.panel.addToStatusArea(
            this.uuid,
            this._indicator
        );
    }


    disable() {
        console.log(
            `${LOG_PREFIX} Disabled`
        );

        this._indicator?.destroy();

        this._indicator = null;
    }
}
