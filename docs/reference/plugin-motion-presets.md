# Motion presets

A `data` plugin can declare button-row and segment motion presets under
`contributes.motionPresets`. Presets are inert JSON: Orca validates them, then runs only
the host-whitelisted effect kinds itself. Plugins never supply CSS, JavaScript, selectors
or raw keyframes.

Presets are opt-in. Orca ships no built-in presets; every target keeps the official
look (no shared indicator, no added motion) until the user picks a preset in
**Settings → Appearance → Button motion** or with **Use now** on the plugin page.

## Manifest

```json
{
  "manifestVersion": 2,
  "execution": "data",
  "id": "magnetic-motion",
  "name": "Magnetic Motion",
  "version": "1.0.0",
  "engines": { "orca": ">=1.4.292" },
  "contributes": {
    "motionPresets": [
      { "id": "magnetic-slide", "title": "Magnetic slide", "path": "motion/magnetic-slide.json" }
    ]
  }
}
```

- `path` is a contained path inside the plugin, at most 16 KiB.
- `engines.orca` must be at least the `Since` of `contributes.motionPresets` (`1.4.292`).
- Up to 16 contributions per plugin; `validate:plugin` checks the preset file in strict mode.

## Preset file

```json
{
  "schemaVersion": 1,
  "presets": [
    {
      "id": "magnetic-slide",
      "title": "Magnetic slide",
      "targets": ["rightSidebar.activityBar", "chat.rightSidebarSegments"],
      "events": {
        "switch": {
          "kind": "slide-magnetic",
          "durationMs": 320,
          "easing": "out-cubic",
          "stretch": { "min": 1.05, "max": 1.09, "midOffset": 0.62, "midScale": 0.96 },
          "indicator": {
            "fill": "token:--color-pill-active-bg",
            "radius": "md",
            "glow": { "color": "token:--color-pill-active-bg", "spreadPx": 12, "opacity": 0.35 },
            "fade": { "fromOpacity": 0.55, "toOpacity": 1 }
          },
          "icon": { "scale": { "from": 1, "to": 1 }, "opacity": { "from": 1, "to": 1 } }
        },
        "press": { "kind": "press-scale", "scale": 0.97, "durationMs": 90, "easing": "out-cubic" },
        "hover": {
          "kind": "glow",
          "color": "token:--color-pill-active-bg",
          "opacity": 0.22,
          "durationMs": 120
        }
      }
    }
  ]
}
```

The registered id is `plugin:<pluginKey>/<preset id>`, where `<pluginKey>` is
`<publisher>.<id>` from the install source (a local-folder install resolves the publisher as
`local`, so the example above becomes `plugin:local.magnetic-motion/magnetic-slide`).

### Targets

`targets` accepts only the MVP target ids:

- `rightSidebar.activityBar` — the right sidebar's top/card activity bar.
- `chat.rightSidebarSegments` — the chat (bot) page's sidebar segments.

### Events and effect kinds

| Event    | Allowed `kind`        | Parameters                                                                                                                     |
| -------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `switch` | `slide-magnetic`      | `stretch` (`min`, `max`, `midOffset`, `midScale`), `indicator` (`fill`, `radius`, `glow`, `fade`), `icon` (`scale`, `opacity`) |
| `switch` | `fade`                | `fromOpacity`, `toOpacity`                                                                                                     |
| `switch` | `scale`               | `fromScale`, `toScale`, `opacity`                                                                                              |
| `switch` | `glow`                | `color`, `opacity`, `spreadPx`                                                                                                 |
| `press`  | `press-scale`         | `scale`                                                                                                                        |
| `hover`  | `glow` / `hover-glow` | `color`, `opacity`, `spreadPx`                                                                                                 |

Every event has `durationMs` (0–1000, default 320 / 90 / 120) and `easing` (`linear`,
`standard`, `out-cubic`, `in-out`; default `out-cubic`).

### Limits and colors

- Scales live in `[0.5, 1.15]`; press scale in `[0.85, 1]`; opacity in `[0, 1]`; glow
  `spreadPx` in `[0, 32]`; `midOffset` in `[0, 1]`; `stretch.min <= stretch.max`.
- `indicator.fill` and glow colors use `token:<css-custom-property>` from the host token
  list (`--color-pill-active-bg`, `--tab-active`, `--foreground`, `--accent`, …). Raw
  colors are validated with the theme color policy and meant for decorative glow only.
- At most 16 presets per file; duplicate preset ids and duplicate targets are refused.

## Host behavior and fallback

- The host places its own indicator and runs the effect with the Web Animations API. It
  never changes button width, labels, icons, hit boxes, overflow or click behavior.
- `prefers-reduced-motion: reduce` skips slide, stretch and keyframes: the indicator
  lands instantly. `forced-colors` hides the indicator; `data-reduce-effects` drops glow.
- Disabling or removing the plugin, choosing `none`, or a preset that fails validation
  leaves every target on the official default. Plugin removal also clears matching
  `settings.motionPresetByTarget` entries.
- A catalog or manifest change that drops a preset falls back to the official default and
  the Settings row notes that the selected preset is unavailable.

## Example plugin

`examples/plugins/magnetic-motion` is an optional sample using the `slide-magnetic`
preset above. It is not installed or enabled by default. See its `README.md` and run
`pnpm validate:plugin examples/plugins/magnetic-motion`.
