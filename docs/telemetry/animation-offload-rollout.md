# Native animations: rollout

`experimentalAnimationOffload` (Settings → Experimental → Native animations) lets endless CSS animations run without the renderer. Others that only change in steps, such as the blinking cursor of terminals drawn without WebGL, wake it for each step instead of each frame. It needs [Stably's Electron build](https://github.com/stablyai/electron), which has the Chromium feature `CompositorAnimationOffload`. On stock Electron the setting stays hidden.

It takes effect at the next start, because Chromium features are fixed at launch.

While it's on, spinners turn smoothly, at 30 frames per second instead of 12 steps. The GPU process draws these frames on Windows and Linux, so for spinners alone it can use as much CPU there as without the setting. On macOS, WindowServer does.

## Dashboard

[Native animations rollout](https://us.posthog.com/project/406068/dashboard/2557808). To change it, edit and run the script, which needs `hog auth login`:

```sh
node config/scripts/telemetry/animation-offload-posthog-dashboard.mjs --check # only tries the queries
node config/scripts/telemetry/animation-offload-posthog-dashboard.mjs
```

| Event                 | When                                                                                      | Key properties                                                                                 |
| --------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `app_opened`          | Each launch                                                                               | `animation_offload`: `unsupported`, `off`, `paused` or `active`                                |
| `app_cpu_usage`       | For the first 30 minutes after a 2 minute settling time, and for up to 30 before a toggle | `main_cpu_pct`, `renderer_cpu_pct`, `gpu_cpu_pct`, `window_minutes`, `trigger`, `sample_group` |
| `gpu_process_crashed` | First unexpected GPU process exit of a launch                                             | `reason`                                                                                       |
| `settings_changed`    | The setting was toggled                                                                   | `setting_key = 'experimentalAnimationOffload'`                                                 |

- CPU figures are percent of one core and cover Orca's own processes. Pages in the built-in browser are left out, and so is what the system's compositor (WindowServer, DWM) does.
- `sample_group = 'health'` is the fixed 5% sample of all installs. `opt_in` rows come from everyone else who has the setting on, or just toggled it.
- Turning the setting on sends a row for the time before it (`trigger = 'toggled'`), so each new user has an "off" row to compare with.
- No row spans a time in which the computer slept.

## Going further

Judge by the first tile, which compares each install with itself. People who opt in run more agents than most, so their medians against everyone else's say little.

| Check, per platform                        | Continue | Hold             | Turn off for everyone |
| ------------------------------------------ | -------- | ---------------- | --------------------- |
| Installs with rows for both states         | ≥ 200    | fewer            |                       |
| Median change of the same installs' CPU    | below 0  | 0 or above       |                       |
| Installs that improved                     | ≥ 60%    | less             |                       |
| GPU crashes per 1,000 launches, on / off   | ≤ 1.25x  | above            | > 2x                  |
| `paused` installs, of those that had it on | < 0.5%   | above            | > 2%                  |
| Turned it off again within two weeks       | < 15%    | above            |                       |
| Reports of frozen or misplaced spinners    | none     | one, unexplained | one, confirmed        |

These limits are starting points; nothing has been measured in the field yet.

## Turning it off

- **For everyone:** turn off `animation-offload` in the `rollout.flags` block of `nudge.json`. Apps read it with their update check, and it applies at their next start.
- **For one install:** the setting itself, or `ORCA_ANIMATION_OFFLOAD=0` in the environment. `=1` forces it on.
- **By itself:** after two GPU process crashes in one session, Orca keeps it off until the next app version, or until the setting is turned off and on again. If a burst of crashes would make Orca on Windows fall back to software rendering, it first tries a restart without this feature.
