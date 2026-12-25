---
name: orca-emulator-android
description: >-
  Android device and emulator control from inside Orca over adb, with the live
  device view in Orca's emulator pane. Use when driving an adb-connected emulator
  or phone on Windows, Linux, or macOS: booting AVDs, taps, swipes, typing,
  hardware buttons, rotation, app install and launch, runtime permissions, the
  accessibility tree, and logcat. For an iOS simulator use the iOS emulator
  skill; build the APK with Gradle first.
license: Apache-2.0
---

# Orca Emulator (Android)

`ORCA` is a placeholder for the executable you resolved in the stub; substitute it before running.

## Command surface

The Android backend shells out to `adb`, plus the SDK `emulator` for AVDs, so it runs on
Windows, Linux, and macOS. Input uses
`adb shell input`, with no extra streaming server.

`ORCA emulator --help` lists the wrapped verbs. Anything else goes through
`ORCA emulator exec --command "<adb shell command>"`, which runs
`adb -s <serial> shell <command>` with the string unvalidated.

`permissions` and `logcat` are Android-only and fail against an iOS device with
`emulator_unsupported`. The other verbs work on both backends, with backend-specific output for `ax` — a `uiautomator` node
tree on Android, a serve-sim node tree on iOS.

Camera and sensor injection are not wrapped; Android virtual-scene is out of scope. Commands
drive the SDK and devices on the host that runs the Orca runtime, including a headless
`orca serve` or SSH host.

## Prerequisites

- Mobile Emulator enabled in Settings. While it is disabled, `ORCA emulator devices` and
  `attach` fail with `emulator_disabled`.
- `adb` from the Android SDK (`ANDROID_HOME`, `ANDROID_SDK_ROOT`, or the per-OS default
  `%LOCALAPPDATA%\Android\Sdk`, `~/Library/Android/sdk`, `~/Android/Sdk`), or a standalone
  `adb` on `PATH` such as a distro `android-tools` package.
- A connected device with USB debugging, or at least one AVD (Android Studio ▸ Device
  Manager). AVDs need the SDK `emulator` package; without it only running devices are listed.
- A booted, adb-visible device before any input or capability command. A shutdown AVD is
  listed with `state: shutdown` and must be started first, by `ORCA emulator attach`,
  Android Studio, or `emulator @<avd>`.

Orca returns a clear message when the SDK is missing
(`Android SDK not found. Install Android Studio and set ANDROID_HOME.`).

Orca boots AVDs headless (`-no-window`) with the renderer that `hw.gpu.mode` in the AVD's config
names, such as `host` or `software`. When it is `auto` (the usual value) or missing, a headless AVD
can fall back to slow software rendering, so on macOS Orca adds `-gpu host`, and starts the AVD again
without it if the emulator exits before booting. To choose for one boot, pass
`--gpu <avd|auto|host>` to `ORCA emulator attach <avd-name>` while the AVD is shut down; a running
AVD keeps its renderer. `auto` is the behavior above, `avd` never adds a flag, and `host` always adds
`-gpu host`. The user's default, `auto` unless changed, is in Settings > Mobile Emulator > Android
graphics.

## Share a phone or running AVD through a paired host

A paired server lists its own authorized USB devices in its workspace’s device picker. Select a device there to connect. To relay a client device to other desktops through a server, open Remote hosts → Emulator sharing on its owner, find its row under **Devices shared by this computer**, choose the relay server, and confirm **Share device**. Choose **Stop sharing** to disconnect relay viewers.

From a local workspace, open the emulator picker and expand **Shared devices**. Each entry names its device host. Selecting a device opens a viewer over the paired connection. Drop a local APK on the viewer to install it. **Disconnect from device** closes your viewer while other desktops can keep using theirs.

On each desktop, open **Settings → Remote Orca servers → Emulator sharing** to configure discovery and automatic sharing with matching Git projects. Choose an Android device, AVD or iOS simulator and select its audience. **All paired desktops** makes it available to clients paired with this host. For narrower access, choose Git projects or specific hosts and workspaces. Request access from the same settings section on the requesting desktop. A trusted desktop administrator can change rules on a paired host, including the administrator requesting access. Leave approval to the user. The device host resolves its own workspaces. For other hosts, Git keys and workspace names are self-reported discovery metadata. Only the paired peer identity is authenticated. Use specific hosts and workspaces when peer identity matters.

Changing a rule disconnects excluded direct Android viewers. A remote direct `--upload` requires a live viewer on that same paired desktop. A CLI attach alone does not start viewing. ADB may finish an install already submitted. Relays have separate owner consent and remain available until stopped on the owner. These rules do not limit existing administrator shell or device commands.

For agent discovery run `ORCA emulator devices --environment <device-host> --from-workspace <full-local-worktree-id> --json`. For a directly attached phone, address the reported device on its host, for example `ORCA emulator button home --environment <device-host> --device <id>`. Use the viewer for touch on a relayed phone.

For an explicit CLI share on the device owner, run
`ORCA emulator share --environment <hub> --device <local-id> --name "Test phone"`.
Choose a label that other users can see. Authorized desktops paired with that hub can open
the device in the hub workspace’s emulator pane and send touch and keyboard input.
Leave the sharing command running. Press Ctrl+C to remove the device from the hub and
disconnect its viewers. The USB debugging authorization stays on the device owner.

To install a build from a paired workspace onto your own connected Android device, run
`ORCA emulator install <relative-apk-path> --on-client --environment <build-host> --worktree <workspace> --device <local-id>`
on the device owner. The path is relative to the remote worktree.

## Operations

Use `--json` for agent-driven calls. Unqualified commands target the worktree's active
device.

| Goal                 | Command                                                                         | Constraint                                                                                                                |
| -------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| List devices + AVDs  | `ORCA emulator devices --json`                                                  | Every backend's devices with a platform column, booted and shutdown.                                                      |
| Attach / make active | `ORCA emulator attach <avd-name-or-serial> --json`                              | Given an AVD name, boots it first. Makes the device active for the worktree.                                              |
| Tap by label         | `ORCA emulator tap --label "Log in" --json`                                     | Exact label. Fails when none or several on-screen elements match, or the element is disabled.                             |
| Wait for a label     | `ORCA emulator wait --label "Welcome" --json`                                   | 10 s by default, `--timeout-ms` changes it; `--gone` waits until it leaves the screen.                                    |
| Single tap           | `ORCA emulator tap <x> <y> --json`                                              | Normalized 0..1 coordinates.                                                                                              |
| Swipe / gesture      | `ORCA emulator gesture '<json>' --json`                                         | Follows every point over the stream; the adb fallback swipes first point to last.                                         |
| Type text            | `ORCA emulator type "user@example.com" --json`                                  | Any text while attached; without a stream, US-ASCII on one line.                                                          |
| Type a password      | `ORCA emulator type --text-stdin --device <serial> --json`                      | Pipe the text in. See "Typing a password".                                                                                |
| Press keyboard key   | `ORCA emulator key ArrowUp --json`                                              | `Backspace`, `Delete`, `Enter`, `Tab`, `Escape`, `Space`, arrows, `Home`, `End`, `PageUp`, `PageDown`.                    |
| Hardware button      | `ORCA emulator button back --json`                                              | `home`, `back`, `recents`, `power`, `volume_up`, `volume_down`.                                                           |
| Rotate               | `ORCA emulator rotate landscape_left --json`                                    | Sets `user_rotation` and disables auto-rotate.                                                                            |
| Shake                | `ORCA emulator shake --json`                                                    | Emulators only; physical phones fail with `emulator_unsupported`. Takes about 1.5 s.                                      |
| Open a link          | `ORCA emulator open-url 'myapp://path?a=1' --json`                              | Web or deep link. Fails with `emulator_url_unhandled` when no app opens it.                                               |
| Screenshot           | `ORCA emulator screenshot --json`                                               | Saves a full-resolution PNG where the CLI runs and returns `path`; `--out <path>` picks the file.                         |
| Install an APK       | `ORCA emulator install ./app-debug.apk --reinstall --json`                      | `--reinstall` passes `-r`. On a paired host, pass an absolute path on that host.                                          |
| Launch an app        | `ORCA emulator launch com.acme.app --activity .MainActivity --json`             | Omit `--activity` to launch the default LAUNCHER activity.                                                                |
| Runtime permission   | `ORCA emulator permissions grant com.acme.app android.permission.CAMERA --json` | Positional order is `<grant\|revoke> <package> <permission>`; `reset` takes no positionals and clears all runtime grants. |
| Accessibility tree   | `ORCA emulator ax --json`                                                       | `uiautomator dump` parsed to a node tree: `bounds` in pixels, `frame` normalized 0..1.                                    |
| Logcat (one-shot)    | `ORCA emulator logcat --lines 200 --json`                                       | Dumps recent lines, parsed to entries.                                                                                    |
| Raw adb shell        | `ORCA emulator exec --command "getprop ro.build.version.sdk" --json`            | Runs `adb -s <serial> shell <command>`.                                                                                   |
| Stop the helper      | `ORCA emulator kill --json`                                                     | Leaves the device booted and ends Orca's session. For a device that was already running.                                  |
| Stop and power off   | `ORCA emulator shutdown --json`                                                 | Stops the helper and shuts the emulator down. For one `attach` booted for you.                                            |
| List emulator tabs   | `ORCA emulator tabs --worktree all --json`                                      | Every open emulator tab; one without a `deviceUdid` has no session.                                                       |
| Close the tab        | `ORCA emulator close-tab --json`                                                | Closes this worktree's emulator tab as the user would; `tab_pinned` means leave it.                                       |
| Stop, close tab      | `ORCA emulator kill --close-tab --json`                                         | `shutdown` takes it too. A pinned tab refuses the command before anything stops.                                          |
| Show it in a split   | `ORCA emulator attach <device> --split --json`                                  | Opens the tab beside your terminal. `--direction horizontal` stacks them; an open tab stays put.                          |

## Targeting

`attach`, or opening the emulator pane, makes one device active per worktree, and unqualified
commands target it. Pass a selector only to override that or reach a second device.

- `--device <serial>` such as `emulator-5554`, from `ORCA emulator devices`. An AVD name
  resolves only once that AVD is booted.
- `--emulator <id>` is an alternative spelling of `--device`: the bridge resolves both
  through the same device lookup.
- `--worktree id:<fullWorktreeId>` or `--worktree active`. The full id is the exact
  `<repo-id>::<path>` value returned by `ORCA worktree list --json`; a bare repo id is not
  valid here.
- `--worktree all` drops worktree scoping on every verb, not only on listing, so a mutating
  command passed `all` runs unscoped. Use it only for listing.
- `ORCA emulator devices` is global and lists every backend; the other verbs route to the
  backend that owns the resolved device.

## Choose the host before using ADB

Record the build workspace, the computer running ADB, the optional relay server, and the device ID from that server’s current inventory. A relay ID is temporary and is valid only on the hub that issued it. After a reconnect, list devices again. The owner and build host may be different.

| Task                                                                         | Command                                                                                                        |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Find attached and explicitly relayed devices                                 | `ORCA emulator devices --environment <host-or-hub> --json`                                                     |
| Open a specific device                                                       | `ORCA emulator attach --environment <host-or-hub> --device <id> --json`                                        |
| Install an APK from the CLI machine on an attached or relayed Android viewer | `ORCA emulator install ./app-debug.apk --upload --environment <host-or-hub> --device <id> --json`              |
| List a handset’s ADB reverse mappings                                        | `ORCA emulator reverse --environment <adb-owner> --device <serial> --json`                                     |
| Reach Metro or another dev server listening on the ADB host                  | `ORCA emulator reverse --environment <adb-owner> --device <serial> --device-port 8081 --host-port 8081 --json` |
| Remove that mapping                                                          | `ORCA emulator reverse --environment <adb-owner> --device <serial> --device-port 8081 --remove --json`         |

ADB reverse requires host administrator access and works independently of viewer grants. Administrators can expose a TCP service on the ADB owner to the device or remove another project’s mapping. Confirm the service and port with the owner before making changes. If the dev server runs on the build host, arrange the project’s normal connection to it first. A reverse mapping does not tunnel between computers. Record whether the command created the mapping. Remove a mapping only if your run created it and held exclusive use of that device port throughout. ADB removes by port and cannot distinguish a replacement mapping. If another run could have reused the port, leave it in place and coordinate cleanup with the owner. Use the owner and serial for launch, logcat, permission and ADB commands. For a relay-only grant, the viewer and APK upload are available through the hub. Request additional access through Settings when needed.

## Constraints

- All coordinates are normalized 0..1 with a top-left origin, never pixels. Orca scales them
  to the device's live resolution. Tap an `ax` element at its `frame` center, `x + width / 2`,
  `y + height / 2`; its `bounds` are pixels.
- Prefer `tap` over `gesture` for a single tap.
- `type` goes over the attached emulator's stream: US keyboard text is typed as keys, and any
  other text is pasted through the device clipboard (replacing it). Trailing newlines press Enter.
  Chrome and WebView pages accept such a paste only within about 5 seconds of a tap, so `tap`
  the field right before typing non-ASCII text there. Without a stream, `type` falls back to
  `adb shell input text`, which takes US-ASCII on one line only.
- `gesture` takes a JSON array of 2 to 64 touch points, or `{"points":[...]}`; one point
  object alone is rejected. Each point is `{"type":"begin","x":0.5,"y":0.8}` with `type`
  `begin`, `move`, or `end`: send `begin`, then any `move` points, then `end`. There is no
  delay or duration field. With a stream Orca follows every point; without one, adb swipes
  straight from the first point to the last. Either way it is one finger, not multi-touch.
- Stop helpers your run started once its viewers have left. A shared device can have other active viewers.
- Leave each device as you found it. Before `attach`, note the device's `state` in
  `ORCA emulator devices --json`. When you are done, run `shutdown` if it was `shutdown`, because
  `attach` booted it for you, and `kill` if it was already `booted`: someone else may be using it.
  Also use `kill` for a physical device, which `shutdown` cannot power off.
- Do not end with `kill` on an emulator you booted. Closing the pane then no longer shuts it down,
  so it keeps using memory until Orca quits.

## Typing a password

`pass show test-app/login | ORCA emulator type --text-stdin --device <serial> --json` types a password.
Orca keeps the text out of process arguments, its own output and logs, and the clipboard.
Screenshots, `ax`, live viewers and the device keyboard can still show whatever the field shows, and
the app receives the text. Pipe it from a password manager or a file only you can read. A shell
command that contains the password, or an environment variable that holds it, can expose it before
Orca reads it.

- `--device` must be the exact serial of a running device, not an AVD name.
- It needs a live stream (`attach` first) and US keyboard characters. Otherwise it fails and nothing
  is typed, because `adb shell input text` would put the text in process arguments.
- One trailing newline is dropped; submit with
  `ORCA emulator key Enter --device <serial>`.
- If typing fails partway, the error says part of the text may have been entered. Clear the field
  before you try again.

Success means the keys were sent, not that a field took them. Type harmless text first and check the
field's `text` with `ORCA emulator ax --device <serial> --json` before you send a real password.

## Examples

```text
ORCA emulator devices --json
ORCA emulator attach emulator-5554 --json
ORCA emulator tap 0.5 0.85 --json
ORCA emulator gesture '[{"type":"begin","x":0.5,"y":0.8},{"type":"move","x":0.5,"y":0.4},{"type":"end","x":0.5,"y":0.2}]' --json
ORCA emulator type "hello world" --json
ORCA emulator button recents --json
ORCA emulator install ./app-debug.apk --reinstall --json
ORCA emulator launch com.acme.app --json
ORCA emulator permissions grant com.acme.app android.permission.CAMERA --json
ORCA emulator ax --json
ORCA emulator logcat --lines 100 --json
ORCA emulator kill --json   # emulator-5554 was already running
```

See also: `orca-emulator` for iOS simulators, `orca-cli` for terminals, worktrees, and the
built-in browser, and `orca-computer-use` for desktop UI outside the emulator.
