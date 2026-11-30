---
name: kairo-emulator-android
description: >-
  Android device and emulator control from inside Kairo over adb, with the live
  device view in Kairo's emulator pane. Use when driving an adb-connected emulator
  or phone on Windows, Linux, or macOS: booting AVDs, taps, swipes, typing,
  hardware buttons, rotation, app install and launch, runtime permissions, the
  accessibility tree, and logcat. For an iOS simulator use the iOS emulator
  skill; build the APK with Gradle first.
license: Apache-2.0
---

# Kairo Emulator (Android)

`KAIRO` is a symbolic placeholder for the executable you resolved in the stub; substitute it before running.

## Command surface

The Android backend shells out to `adb`, plus the SDK `emulator` for AVDs, so it runs on
Windows, Linux, and macOS. Input uses
`adb shell input`, with no extra streaming server.

`KAIRO emulator --help` lists the wrapped verbs. Anything else goes through
`KAIRO emulator exec --command "<adb shell command>"`, which runs
`adb -s <serial> shell <command>` with the string unvalidated.

`install`, `launch`, `permissions`, and `logcat` are Android-only and fail against an iOS
device with `emulator_unsupported`. `tap`, `type`, `gesture`, `button`, `rotate`, `ax`, and
`exec` work on both backends, with backend-specific output for `ax` — a `uiautomator` node
tree on Android, a serve-sim node tree on iOS.

Camera and sensor injection are not wrapped; Android virtual-scene is out of scope. Commands
drive the SDK and devices on the host that runs the Kairo runtime, including a headless
`kairo serve` or SSH host.

## Prerequisites

- `adb` from the Android SDK (`ANDROID_HOME`, `ANDROID_SDK_ROOT`, or the per-OS default
  `%LOCALAPPDATA%\Android\Sdk`, `~/Library/Android/sdk`, `~/Android/Sdk`), or a standalone
  `adb` on `PATH` such as a distro `android-tools` package.
- A connected device with USB debugging, or at least one AVD (Android Studio ▸ Device
  Manager). AVDs need the SDK `emulator` package; without it only running devices are listed.
- A booted, adb-visible device before any input or capability command. A shutdown AVD is
  listed with `state: shutdown` and must be started first, by `KAIRO emulator attach`,
  Android Studio, or `emulator @<avd>`.

Kairo returns a clear message when the SDK is missing
(`Android SDK not found. Install Android Studio and set ANDROID_HOME.`).

## Operations

Use `--json` for agent-driven calls. Unqualified commands target the worktree's active
device.

| Goal                 | Command                                                                          | Constraint                                                                                                                |
| -------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| List devices + AVDs  | `KAIRO emulator devices --json`                                                  | Every backend's devices with a platform column, booted and shutdown.                                                      |
| Attach / make active | `KAIRO emulator attach <avd-name-or-serial> --json`                              | Given an AVD name, boots it first. Makes the device active for the worktree.                                              |
| Single tap           | `KAIRO emulator tap <x> <y> --json`                                              | Normalized 0..1 coordinates.                                                                                              |
| Swipe / gesture      | `KAIRO emulator gesture '<json>' --json`                                         | adb approximates the path by its endpoints, first point to last.                                                          |
| Type text            | `KAIRO emulator type "user@example.com" --json`                                  | Any text while attached; without a stream, US-ASCII on one line.                                                          |
| Hardware button      | `KAIRO emulator button back --json`                                              | `home`, `back`, `recents`, `power`, `volume_up`, `volume_down`.                                                           |
| Rotate               | `KAIRO emulator rotate landscape_left --json`                                    | Sets `user_rotation` and disables auto-rotate.                                                                            |
| Install an APK       | `KAIRO emulator install ./app-debug.apk --reinstall --json`                      | `--reinstall` passes `-r`.                                                                                                |
| Launch an app        | `KAIRO emulator launch com.acme.app --activity .MainActivity --json`             | Omit `--activity` to launch the default LAUNCHER activity.                                                                |
| Runtime permission   | `KAIRO emulator permissions grant com.acme.app android.permission.CAMERA --json` | Positional order is `<grant\|revoke> <package> <permission>`; `reset` takes no positionals and clears all runtime grants. |
| Accessibility tree   | `KAIRO emulator ax --json`                                                       | `uiautomator dump` parsed to a node tree.                                                                                 |
| Logcat (one-shot)    | `KAIRO emulator logcat --lines 200 --json`                                       | Dumps recent lines, parsed to entries.                                                                                    |
| Raw adb shell        | `KAIRO emulator exec --command "getprop ro.build.version.sdk" --json`            | Runs `adb -s <serial> shell <command>`.                                                                                   |
| Stop the helper      | `KAIRO emulator kill --json`                                                     | Leaves the device booted.                                                                                                 |
| Stop and power off   | `KAIRO emulator shutdown --json`                                                 | Stops the helper and shuts the device down.                                                                               |

## Targeting

`attach`, or opening the emulator pane, makes one device active per worktree, and unqualified
commands target it. Pass a selector only to override that or reach a second device.

- `--device <serial>` such as `emulator-5554`, from `KAIRO emulator devices`. An AVD name
  resolves only once that AVD is booted.
- `--emulator <id>` is an alternative spelling of `--device`: the bridge resolves both
  through the same device lookup.
- `--worktree id:<fullWorktreeId>` or `--worktree active`. The full id is the exact
  `<repo-id>::<path>` value returned by `KAIRO worktree list --json`; a bare repo id is not
  valid here.
- `--worktree all` drops worktree scoping on every verb, not only on listing, so a mutating
  command passed `all` runs unscoped. Use it only for listing.
- `KAIRO emulator devices` is global and lists every backend; the other verbs route to the
  backend that owns the resolved device.

## Constraints

- All coordinates are normalized 0..1 with a top-left origin, never pixels. Kairo scales them
  to the device's live resolution.
- Prefer `tap` over `gesture` for a single tap.
- `type` goes over the attached emulator's stream: US keyboard text is typed as keys, and any
  other text is pasted through the device clipboard (replacing it). Trailing newlines press Enter.
  Chrome and WebView pages accept such a paste only within about 5 seconds of a tap, so `tap`
  the field right before typing non-ASCII text there. Without a stream, `type` falls back to
  `adb shell input text`, which takes US-ASCII on one line only.
- `gesture` is a straight swipe between the first and last point, so it fits scrolling and
  swiping but not a true multi-touch path.
- Run `kill` when you are done. A helper left running holds the device until Kairo quits.

## Examples

```text
KAIRO emulator devices --json
KAIRO emulator attach emulator-5554 --json
KAIRO emulator tap 0.5 0.85 --json
KAIRO emulator type "hello world" --json
KAIRO emulator button recents --json
KAIRO emulator install ./app-debug.apk --reinstall --json
KAIRO emulator launch com.acme.app --json
KAIRO emulator permissions grant com.acme.app android.permission.CAMERA --json
KAIRO emulator ax --json
KAIRO emulator logcat --lines 100 --json
KAIRO emulator kill --json
```

See also: `kairo-emulator` for iOS simulators, `kairo-cli` for terminals, worktrees, and the
built-in browser, and `kairo-computer-use` for desktop UI outside the emulator.
