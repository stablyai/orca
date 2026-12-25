---
name: orca-emulator
description: >-
  iOS Simulator control from inside Orca, with the live device view in Orca's
  emulator pane. Use when driving a booted Apple Simulator on macOS: taps,
  gestures, typing, hardware buttons, rotation, app install and launch, and the
  accessibility tree, or when an iOS change needs simulator evidence. For an
  Android device or emulator use the Android emulator skill; build the app with
  xcodebuild first.
license: Apache-2.0
---

# Orca Emulator (iOS)

`ORCA` is a placeholder for the executable you resolved in the stub; substitute it before running.

## Command surface

`ORCA emulator --help` lists the wrapped verbs. Anything else goes through
`ORCA emulator exec --command "<serve-sim command>"`, which forwards the string to serve-sim
unvalidated with the active device injected.

`permissions` and `logcat` are Android-only and fail against an iOS device with
`emulator_unsupported`. The other verbs work on both backends.

Commands drive devices on the host that runs the Orca runtime. Simulators need that host to
be a Mac, so a Linux `orca serve` or SSH host can drive only Android devices.

## Prerequisites

- Mobile Emulator enabled in Settings. While it is disabled, `ORCA emulator devices` and
  `attach` fail with `emulator_disabled`.
- macOS with the Xcode Command Line Tools (`xcrun --version`).
- A booted simulator (`xcrun simctl list devices booted`), or let `attach` boot one.
- An active session for the worktree before any input verb: run `ORCA emulator attach` or
  open the emulator pane.
- In a `pnpm dev` checkout, run `pnpm build:cli` before the first emulator command so the
  dev CLI shim reaches this worktree's runtime instead of a packaged install.

Orca reports a clear error when the host is missing macOS or the Xcode tools.

## Operations

Use `--json` for agent-driven calls. Unqualified commands target the worktree's active
device.

| Goal                     | Command                                                     | Constraint                                                                                                                                                            |
| ------------------------ | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| List worktree's sessions | `ORCA emulator list --json`                                 | The worktree's attached sessions, iOS and Android; `--worktree all` lists every worktree's. Use a row's `deviceUdid` for `--device`.                                  |
| List devices everywhere  | `ORCA emulator devices --json`                              | Every backend's devices with a platform column, booted and shutdown.                                                                                                  |
| Attach / make active     | `ORCA emulator attach "iPhone 16 Pro" --json`               | Starts the helper if needed and makes the device active for the worktree. `--focus` switches the UI; it does not by default.                                          |
| Tap by label             | `ORCA emulator tap --label "Log in" --json`                 | Exact label. Fails when none or several on-screen elements match, or the element is disabled.                                                                         |
| Wait for a label         | `ORCA emulator wait --label "Welcome" --json`               | 10 s by default, `--timeout-ms` changes it; `--gone` waits until it leaves the screen.                                                                                |
| Single tap               | `ORCA emulator tap <x> <y> --json`                          | Normalized 0..1 coordinates.                                                                                                                                          |
| Multi-step gesture       | `ORCA emulator gesture '<json>' --json`                     | Begin/move/end points. Use `tap` for a single tap.                                                                                                                    |
| Type text                | `ORCA emulator type "text" --json`                          | Any text. US keyboard text on a US hardware layout is typed as keys; other text is pasted via the simulator pasteboard.                                               |
| Type a password          | `ORCA emulator type --text-stdin --device <udid> --json`    | Pipe the text in. See "Typing a password".                                                                                                                            |
| Press keyboard key       | `ORCA emulator key ArrowUp --json`                          | `Backspace`, `Delete`, `Enter`, `Tab`, `Escape`, `Space`, `ArrowUp` (and the other arrows), `Home`, `End`, `PageUp`, `PageDown`. Needs an attached session.           |
| Hardware button          | `ORCA emulator button home --json`                          | `home` and `side_button` are documented by the CLI spec; other names such as `swipe_home`, `app_switcher`, `lock`, and `siri` are forwarded to serve-sim unvalidated. |
| Rotate device            | `ORCA emulator rotate landscape_left --json`                | The orientation persists for subsequent gestures.                                                                                                                     |
| Install an app           | `ORCA emulator install ./build/MyApp.app --json`            | A `.app` built for the simulator, not an `.ipa`. Replaces an installed copy and keeps its data. On a paired host, pass an absolute path on that host.                 |
| Launch an app            | `ORCA emulator launch com.acme.app --json`                  | Takes the bundle id; `--activity` is Android-only.                                                                                                                    |
| Shake                    | `ORCA emulator shake --json`                                | One real device shake.                                                                                                                                                |
| Open a link              | `ORCA emulator open-url 'myapp://path?a=1' --json`          | Web or deep link. Fails with `emulator_url_unhandled` when no app opens it.                                                                                           |
| Screenshot               | `ORCA emulator screenshot --json`                           | Saves a full-resolution PNG where the CLI runs and returns `path`; `--out <path>` picks the file.                                                                     |
| Accessibility tree       | `ORCA emulator ax --json`                                   | serve-sim node tree, capped at 500 nodes, frames normalized 0..1 with a top-left origin. Needs an active session.                                                     |
| Raw passthrough          | `ORCA emulator exec --command "ca-debug blended on" --json` | serve-sim subcommand string, without a `serve-sim` prefix.                                                                                                            |
| Stop the helper          | `ORCA emulator kill --json`                                 | Leaves the device booted and drops Orca's session, so nothing shuts it down later. For a device that was already running.                                             |
| Stop and power off       | `ORCA emulator shutdown --json`                             | Stops the helper and shuts the simulator down. For a device `attach` booted for you.                                                                                  |
| List emulator tabs       | `ORCA emulator tabs --worktree all --json`                  | Every open emulator tab; one without a `deviceUdid` has no session.                                                                                                   |
| Close the tab            | `ORCA emulator close-tab --json`                            | Closes this worktree's emulator tab as the user would; `tab_pinned` means leave it.                                                                                   |
| Stop, close tab          | `ORCA emulator kill --close-tab --json`                     | `shutdown` takes it too. A pinned tab refuses the command before anything stops.                                                                                      |
| Show it in a split       | `ORCA emulator attach <device> --split --json`              | Opens the tab beside your terminal. `--direction horizontal` stacks them; an open tab stays put.                                                                      |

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
  `<repo-id>::<path>` value returned by `ORCA worktree list --json`; a bare repo id is not
  valid here.
- `--worktree all` drops worktree scoping on every verb, not only on listing, so a mutating
  command passed `all` runs unscoped. Use it only for listing.

## Constraints

- All coordinates are normalized 0..1 with a top-left origin, never pixels. In portrait, tap an
  `ax` element at its frame center: `x + width / 2`, `y + height / 2`. In landscape those frames
  follow the app while `tap <x> <y>` stays in the portrait device frame, so use `tap --label`,
  which converts them.
- `tap --label` and `wait` see only what `ax` returns. The tree can miss web content, and it does
  not say when one element covers another.
- `gesture` takes a JSON array of 2 to 64 touch points, or `{"points":[...]}`; one point
  object alone is rejected. Each point is `{"type":"begin","x":0.5,"y":0.8}` with `type`
  `begin`, `move`, or `end`: send `begin`, then any `move` points, then `end`. Orca paces the
  points itself; there is no delay or duration field. An optional integer `edge` marks a system
  edge gesture: 0 none, 1 left, 2 top, 3 bottom, 4 right.
- Prefer `tap` over `gesture` for a single tap. A separate gesture begin/end pair can be
  interpreted as a long press because of WebSocket overhead; `tap` sends the quick sequence.
- `type` accepts any text. Text that is not US keyboard text, or any text once the simulator's
  hardware keyboard is not U.S., goes through the simulator pasteboard and Cmd+V, so it needs an
  attached session and replaces the simulator's clipboard. Trailing newlines are still Enter.
- While the pane has keyboard focus, Orca sets the simulator's hardware keyboard layout to the
  Mac's current layout and restores it when the helper stops.
- The pane and the CLI share one stream and one helper, so closing the pane can stop the
  stream.
- Leave each device as you found it. Before `attach`, note the device's `state` in
  `ORCA emulator devices --json`. When you are done, run `shutdown` if it was `shutdown`, because
  `attach` booted it for you, and `kill` if it was already `booted`: someone else may be using it.
- Do not end with `kill` on a device you booted. Orca loses track of it, so closing the pane or
  quitting Orca no longer shuts it down and it keeps using memory.
- The iOS backend drives private simulator APIs, so an Xcode update can change its behavior.
- Xcode's Device Hub, or another automation tool, can take over a simulator's touch and keyboard
  input. `tap`, `type`, `key`, and `gesture` then fail with `emulator_input_blocked`. Quit Device Hub,
  which shuts the simulator down, then attach again. If the tool must stay open, or input stays dead
  without that error, run
  `xcrun simctl spawn <udid> notifyutil -s com.apple.coredevice.dtuhidd.active 0` and
  `xcrun simctl spawn <udid> launchctl kickstart -k system/com.apple.backboardd` (this closes
  running apps), then `kill` and attach again. A user can do the same in the emulator pane with
  `Repair input…`, under More actions.

## Typing a password

`pass show test-app/login | ORCA emulator type --text-stdin --device <udid> --json` types a password.
Orca keeps the text out of process arguments, its own output and logs, and the clipboard.
Screenshots, `ax` and live viewers still show whatever the field shows, and the app receives the
text. Pipe it from a password manager or a file only you can read. A shell command that contains the
password, or an environment variable that holds it, can expose it before Orca reads it.

- `--device` must be the exact UDID of a booted simulator, not a name.
- Only US keyboard characters are accepted. Other text, or a simulator whose hardware keyboard is not
  U.S., fails with `emulator_unsupported` and nothing is typed.
- One trailing newline is dropped; submit with
  `ORCA emulator key Enter --device <udid>`.
- If typing fails partway, the error says part of the text may have been entered. Clear the field
  before you try again.

Check the route with harmless text first. Success means the keys were sent, not that a field took
them:

1. Find a plain text field with `ORCA emulator ax --device <udid> --json` and tap its center.
2. `printf 'smoke-test' | ORCA emulator type --text-stdin --device <udid> --json`.
3. Run `ax` again and check that the field's `value` is `smoke-test`.
4. Only then focus the password field and pipe the password.

## Examples

```text
ORCA emulator list --json
ORCA emulator attach "iPhone 16 Pro" --json
ORCA emulator tap 0.5 0.8 --json
ORCA emulator gesture '[{"type":"begin","x":0.5,"y":0.8},{"type":"move","x":0.5,"y":0.4},{"type":"end","x":0.5,"y":0.2}]' --json
ORCA emulator type "user@example.com" --json
ORCA emulator button home --json
ORCA emulator ax --json
ORCA emulator exec --command "ca-debug blended on" --json
ORCA emulator shutdown --device "iPhone 16 Pro" --json
```

See also: `orca-emulator-android` for Android devices, `orca-cli` for terminals, worktrees,
and the built-in browser, and `orca-computer-use` for desktop UI outside the simulator.

## Devices on another host

For Android discovery, sharing and APK installation, use `orca-emulator-android`. Keep the device owner, hub and device ID together when selecting a device.

List devices on the simulator owner or relay with `ORCA emulator devices --environment <host> --json`. Open the reported ID with `ORCA emulator attach --environment <host> --device <id> --json`. Relay IDs expire when the owner stops sharing. Use the paired viewer for streamed touch and keyboard input. Use the simulator owner's environment for AX, rotation and lifecycle commands. Coordinate shutdown with other viewers.
