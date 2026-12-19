# `topo-desktop-agent`

Topo's built-in VNC server, so remote desktop works without installing TigerVNC or turning on a system screen-sharing service. It serves RFB 3.8 with VNC authentication, Tight (fill + JPEG) and Raw encodings, and DesktopSize. That is what noVNC on the phone and in the desktop viewer needs.

## Platforms

| Platform    | Capture                             | Input             |
| ----------- | ----------------------------------- | ----------------- |
| Windows     | GDI (all monitors, cursor drawn in) | `SendInput`       |
| macOS       | CoreGraphics, main display          | posted `CGEvent`s |
| Linux (X11) | `GetImage` + XFixes cursor          | XTEST             |

Wayland is refused with a clear error. Topo then falls back to a system VNC server on port 5900, if there is one.

On macOS, Topo needs **Screen Recording** and **Accessibility** permission.

## Stdio protocol

`topo-desktop-agent open` prints one JSON line and then serves exactly one loopback client:

```json
{ "type": "listening", "port": 53001, "password": "k3XyPq9a", "mode": "user" }
```

- `password` is a fresh one-time VNC password. One failed authentication ends the agent.
- The agent exits when its stdin closes, or after 30 s if no client connects.
- Failures print `{"type":"error","message":"..."}` and exit non-zero.

## Windows lock screen and UAC (`mode: "system"`)

A normal process cannot see or drive the Winlogon (lock screen) and UAC secure desktops. The optional **Topo Desktop Agent** service makes that possible:

1. The service binary is copied under `%ProgramFiles%\Topo Desktop Agent`, so a non-admin cannot replace what runs as SYSTEM.
2. `open` connects to `\\.\pipe\topo-desktop-agent` and checks that the server process lives in session 0, which only services do.
   - The service only accepts callers from the active console session.
   - For each caller it launches `serve --mode system` as SYSTEM inside that session.
3. The agent follows the input desktop (`OpenInputDesktop` + `SetThreadDesktop`) before every capture and input event.
4. Ctrl+Alt+Del signals an inherited event. The service answers with `SendSAS`, enabled through the `SoftwareSASGeneration` policy, which the installer sets only if it was off and restores on uninstall.

Commands:

- `install-service-elevated` / `uninstall-service-elevated`: shows one UAC prompt.
- `service-status`: prints JSON with `installed`, `running`, `installedVersion` and `version`.

Without the service, `open` serves as the current user. Everything works except the secure desktops.

## Build & test

```bash
cargo clippy --manifest-path native/topo-desktop-agent/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path native/topo-desktop-agent/Cargo.toml
node config/scripts/native-build/build-topo-desktop-agent.mjs
```
