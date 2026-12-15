---
name: topo-emulator
description: >-
  iOS Simulator control from inside Topo, with the live device view in Topo's
  emulator pane. Use when driving a booted Apple Simulator on macOS: taps,
  gestures, typing, hardware buttons, rotation, and the accessibility tree, or
  when an iOS change needs simulator evidence. For an Android device or emulator
  use the Android emulator skill; build and install the app with xcodebuild or
  simctl first.
license: Apache-2.0
---

# Topo Emulator (iOS)

`TOPO` is a placeholder for the executable you resolved in the stub; substitute it before running.

## Command surface

`TOPO emulator --help` lists the wrapped verbs. Anything else goes through
`TOPO emulator exec --command "<serve-sim command>"`, which forwards the string to serve-sim
unvalidated with the active device injected.

`install`, `launch`, `permissions`, and `logcat` are Android-only and fail against an iOS
device with `emulator_unsupported`. `tap`, `type`, `gesture`, `button`, `rotate`, `ax`, and
`exec` work on both backends.

Commands drive devices on the host that runs the Topo runtime. Simulators need that host to
be a Mac, so a Linux `topo serve` or SSH host can drive only Android devices.

## Prerequisites

- Mobile Emulator enabled in Settings. While it is disabled, `TOPO emulator devices` and
  `attach` fail with `emulator_disabled`.
- macOS with the Xcode Command Line Tools (`xcrun --version`).
- A booted simulator (`xcrun simctl list devices booted`), or let `attach` boot one.
- An active session for the worktree before any input verb: run `TOPO emulator attach` or
  open the emulator pane.
- In a `pnpm dev` checkout, run `pnpm build:cli` before the first emulator command so the
  dev CLI shim reaches this worktree's runtime instead of a packaged install.

Topo reports a clear error when the host is missing macOS or the Xcode tools.

## Operations

Use `--json` for agent-driven calls. Unqualified commands target the worktree's active
device.

| Goal                     | Command                                                     | Constraint                                                                                                                                                            |
| ------------------------ | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| List worktree's sessions | `TOPO emulator list --json`                                 | The worktree's attached sessions, iOS and Android; `--worktree all` lists every worktree's. Use a row's `deviceUdid` for `--device`.                                  |
| List devices everywhere  | `TOPO emulator devices --json`                              | Every backend's devices with a platform column, booted and shutdown.                                                                                                  |
| Attach / make active     | `TOPO emulator attach "iPhone 16 Pro" --json`               | Starts the helper if needed and makes the device active for the worktree. `--focus` switches the UI; it does not by default.                                          |
| Single tap               | `TOPO emulator tap <x> <y> --json`                          | Normalized 0..1 coordinates.                                                                                                                                          |
| Multi-step gesture       | `TOPO emulator gesture '<json>' --json`                     | Begin/move/end points. Use `tap` for a single tap.                                                                                                                    |
| Type text                | `TOPO emulator type "text" --json`                          | Any text. US keyboard text on a US hardware layout is typed as keys; other text is pasted via the simulator pasteboard.                                               |
| Hardware button          | `TOPO emulator button home --json`                          | `home` and `side_button` are documented by the CLI spec; other names such as `swipe_home`, `app_switcher`, `lock`, and `siri` are forwarded to serve-sim unvalidated. |
| Rotate device            | `TOPO emulator rotate landscape_left --json`                | The orientation persists for subsequent gestures.                                                                                                                     |
| Accessibility tree       | `TOPO emulator ax --json`                                   | serve-sim node tree, capped at 500 nodes, frames normalized 0..1 with a top-left origin. Needs an active session.                                                     |
| Raw passthrough          | `TOPO emulator exec --command "ca-debug blended on" --json` | serve-sim subcommand string, without a `serve-sim` prefix.                                                                                                            |
| Stop the helper          | `TOPO emulator kill --json`                                 | Leaves the device booted.                                                                                                                                             |
| Stop and power off       | `TOPO emulator shutdown --json`                             | Stops the helper and shuts the simulator device down.                                                                                                                 |

## Targeting

`attach`, or opening the emulator pane, makes one device active per worktree, and unqualified
commands target it. Pass a selector only to override that or reach a second device. With no
active session an unqualified command fails with `emulator_no_active`; attach or open the pane
and retry.

- `--device "iPhone 16 Pro"` or `--device <udid>`, from `list` or `devices`.
  `--emulator <id>` is an alternative spelling: the bridge resolves both through the same lookup. These
  selectors apply to the action verbs; `list` and `devices` take only `--worktree`, and
  `attach` names its device as a positional argument.
- `--worktree id:<fullWorktreeId>` or `--worktree active`. The full id is the exact
  `<repo-id>::<path>` value returned by `TOPO worktree list --json`; a bare repo id is not
  valid here.
- `--worktree all` drops worktree scoping on every verb, not only on listing, so a mutating
  command passed `all` runs unscoped. Use it only for listing.

## Constraints

- All coordinates are normalized 0..1 with a top-left origin, never pixels. Tap an `ax`
  element at its frame center: `x + width / 2`, `y + height / 2`.
- `gesture` takes a JSON array of 2 to 64 touch points, or `{"points":[...]}`; one point
  object alone is rejected. Each point is `{"type":"begin","x":0.5,"y":0.8}` with `type`
  `begin`, `move`, or `end`: send `begin`, then any `move` points, then `end`. Topo paces the
  points itself; there is no delay or duration field. An optional integer `edge` marks a system
  edge gesture: 0 none, 1 left, 2 top, 3 bottom, 4 right.
- Prefer `tap` over `gesture` for a single tap. A separate gesture begin/end pair can be
  interpreted as a long press because of WebSocket overhead; `tap` sends the quick sequence.
- `type` accepts any text. Text that is not US keyboard text, or any text once the simulator's
  hardware keyboard is not U.S., goes through the simulator pasteboard and Cmd+V, so it needs an
  attached session and replaces the simulator's clipboard. Trailing newlines are still Enter.
- While the pane has keyboard focus, Topo sets the simulator's hardware keyboard layout to the
  Mac's current layout and restores it when the helper stops.
- The pane and the CLI share one stream and one helper, so closing the pane can stop the
  stream.
- Run `kill` when you are done. A helper left running holds the device until Topo quits.
- The iOS backend drives private simulator APIs, so an Xcode update can change its behavior.
- While Xcode's Device Hub is running, the simulator drops Topo's touch and keyboard input, so
  `tap`, `type`, and `gesture` fail with `emulator_input_blocked`. Quit Device Hub, which shuts
  the simulator down, then attach again. If Device Hub must stay open, run
  `xcrun simctl spawn <udid> notifyutil -s com.apple.coredevice.dtuhidd.active 0` and
  `xcrun simctl spawn <udid> launchctl kickstart -k system/com.apple.backboardd` (this closes
  running apps), then `kill` and attach again.

## Examples

```text
TOPO emulator list --json
TOPO emulator attach "iPhone 16 Pro" --json
TOPO emulator tap 0.5 0.8 --json
TOPO emulator gesture '[{"type":"begin","x":0.5,"y":0.8},{"type":"move","x":0.5,"y":0.4},{"type":"end","x":0.5,"y":0.2}]' --json
TOPO emulator type "user@example.com" --json
TOPO emulator button home --json
TOPO emulator ax --json
TOPO emulator exec --command "ca-debug blended on" --json
TOPO emulator kill --device "iPhone 16 Pro" --json
```

See also: `topo-emulator-android` for Android devices, `topo-cli` for terminals, worktrees,
and the built-in browser, and `topo-computer-use` for desktop UI outside the simulator.
