# Magnetic Motion (example)

An optional, declarative `data` plugin that contributes one motion preset, `Magnetic slide`.
Its registered id is `plugin:<publisher>.<id>/magnetic-slide`, where `<publisher>.<id>` is
assigned from where the plugin is installed (for example a local-folder install uses
`plugin:local.magnetic-motion/magnetic-slide`; a catalog install uses the repository owner). It is
not built into Orca, is not installed or enabled by default, and has no effect until the user
selects it in **Settings → Appearance → Button motion** (or with **Use now** on the plugin's page).

## What it does

On the right sidebar activity bar (`rightSidebar.activityBar`) and the chat sidebar segments
(`chat.rightSidebarSegments`), switching tabs slides the host-owned indicator with a slight magnetic
stretch (`scaleX` 1.05–1.09, mid-travel dip at offset 0.62) in 320 ms with `out-cubic` easing. The
indicator uses the theme's pill token with a thin hairline and soft glow; buttons keep their own
width, labels and icons, and the chat header never expands.

It also declares a small press feedback (`press-scale`) and hover glow (`glow`) that the host runs
on each button's composited layer without changing its layout box.

## Files

- `orca-plugin.json` — manifest with `contributes.motionPresets`.
- `motion/magnetic-slide.json` — the declarative preset parameters (`schemaVersion: 1`).

## Behavior and fallback

The preset is pure data: no CSS, JS, selectors or arbitrary keyframes. The host validates it before
use, applies `prefers-reduced-motion` (no slide or stretch, instant selection) and hides the
indicator in forced-colors mode. Disabling or removing the plugin, or a failed validation, leaves
each target on Orca's official default: each button paints its own active pill, with no shared
indicator and no added animation.

Validate it from the repository root:

```sh
pnpm validate:plugin examples/plugins/magnetic-motion
```
