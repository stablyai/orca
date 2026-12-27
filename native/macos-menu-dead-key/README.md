# macOS key guards

## Dead keys in menu routing

On macOS 27, `-[NSMenu performKeyEquivalent:]` indexes character zero of
`charactersIgnoringModifiers` for key-down events with `NSEventModifierFlagNumericPad`.
An empty dead-key string raises `NSInvalidArgumentException` before Electron or
the renderer can handle it (#43213).

The N-API addon returns `NO` for that event shape, leaving it available to the
normal text-input responder. All other events use the original AppKit method.
Installation is limited to macOS 27 and later, runs on the main thread before
window creation, and survives menu rebuilds. It does not catch native exceptions
or change signal handlers. Remove this workaround after the upstream AppKit fix
is available on the supported macOS versions.

## Ctrl+/ alert sound

macOS binds Ctrl+/ to `insertRightToLeftSlash:`. Chromium passes each key-down to
`interpretKeyEvents:`, where AppKit plays the alert sound for that command before the
page gets its `keydown` (#28442), so renderer code cannot stop it.

On every macOS version, the addon overrides `interpretKeyEvents:` on Chromium's
`RenderWidgetHostViewCocoa` and returns early only for a single key-down of `/` with
exactly Control held and no marked text, while a plain keyboard layout is selected. The
page still gets the `keydown`, so the terminal sends `0x1F`. With an input method
selected, Ctrl+/ goes to it as before, because some input methods use that key; the alert
still plays if the input method ignores it. If an Electron upgrade drops the class or
method, nothing is installed and main logs a warning. With a plain layout, a custom `^/`
binding in `~/Library/KeyBindings` does not run inside Orca.

On 2026-12-24, m4air (macOS 27.2.1, arm64) ran the built addon in a hidden Electron
45.8.2 window with xterm, sending native key events and counting system sound calls:
Ctrl+/ went from 5 of 5 alerts to 0 of 5 and still sent `0x1F` each time, also in a
window opened later. Caps Lock+Ctrl+/, Ctrl+keypad `/` and layouts that type `/` with
Shift still play the alert. With the input-source lookup stubbed to report a Korean input
method, Ctrl+/ still reached AppKit (5 of 5 alerts). A real input method and a physical
key press in a focused Orca window were not tested.

## Keyboard type

The addon also exports `keyboardType()`, the physical type of the keyboard used last.
Main reads it on window focus to reuse the cached keyboard layout only while the
same type of keyboard (ANSI, ISO, JIS) is in use.

## Checking the dead-key guard

To reproduce the native fault without showing or focusing a window:

```sh
clang -fobjc-arc -framework AppKit native/macos-menu-dead-key/probe-menu-dead-key.m -o /tmp/orca-dead-key-probe
ORCA_BACKGROUND_LAUNCH=1 /tmp/orca-dead-key-probe
```

The unguarded probe exits 42 with `characterAtIndex:` out of bounds. The automated
regression test that built both Mac architectures and loaded the guard into this probe
was removed in the test-suite reduction; the probe above is the remaining manual check.

On 2026-11-16, m4air (macOS 27.2, 26B123, arm64), accessed through `orca --environment
m4air`, reproduced the report's `NSMenu performKeyEquivalent: + 80` exception
before the fix. The guarded probe passed, including Command+C and a numeric-pad
shortcut. A hidden Orca Electron 43.8.7 dev instance also passed the native menu
event and subsequent native text delivery to its search field. Physical ABNT2
composition and the reported signal-handler spin were not reproduced; an
isolated Electron exception probe terminated instead of spinning.
