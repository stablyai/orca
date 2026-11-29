# Kairo Linux Operations

How to install, run, upgrade, develop against, and roll back Kairo on Linux. This covers the packaged desktop application and its `kairo` CLI. It does not cover Orca upstream services, macOS signing, or Windows packaging.

## Identity

Kairo owns the package, executable, CLI, terminal daemon, and profiles described below. Do not substitute Orca paths or binaries when operating Kairo.

| Resource           | Value                                                            |
| ------------------ | ---------------------------------------------------------------- |
| Package            | `kairo`                                                          |
| Product version    | Read from `package.json`, `kairo --version`, or Settings > About |
| Application ID     | `io.saelix.kairo`                                                |
| Install root       | `/opt/Kairo`                                                     |
| Desktop executable | `/opt/Kairo/kairo`                                               |
| CLI symlink        | `/usr/bin/kairo` -> `/opt/Kairo/resources/bin/kairo`             |
| User data          | `~/.config/Kairo` by default, or `--user-data-dir`               |
| User home          | `~/.kairo` (hooks, credentials, shared caches)                   |
| Terminal daemon    | Profile-owned socket under `<user-data-dir>/daemon`              |

Verify an installed artifact:

```bash
dpkg -s kairo
kairo --version
readlink -f /usr/bin/kairo
stat -c '%a %U %G %n' /opt/Kairo/chrome-sandbox   # expect 4755 root root
```

Compare the installed application payload with the accepted build before using a new checkpoint:

```bash
sha256sum /opt/Kairo/resources/app.asar
sha256sum dist/linux-unpacked/resources/app.asar   # from the accepted checkout
dpkg-deb --fsys-tarfile dist/kairo_<version>_amd64.deb \
  | tar -xO ./opt/Kairo/resources/app.asar | sha256sum
```

The three hashes must match for the package and the checkout to describe the same application build. `dpkg -V kairo` additionally verifies package-installed files when run with enough privilege; read-only `md5sum -c /var/lib/dpkg/info/kairo.md5sums` works for everything the user can read.

## Install or Upgrade the DEB

Back up profiles before changing versions:

```bash
cp -a ~/.config/Kairo ~/.config/Kairo.pre-upgrade
cp -a ~/.kairo ~/.kairo.pre-upgrade
```

Install the current package and let `apt` resolve dependencies:

```bash
sudo apt install ./kairo_<version>_amd64.deb
```

The post-install step keeps Chromium's sandbox helper usable by setting `/opt/Kairo/chrome-sandbox` to mode `4755`, owned by root. It never replaces an unrelated `/usr/bin/kairo`; it only creates or refreshes a symlink that points at `/opt/Kairo/resources/bin/kairo`.

Verify after install:

```bash
kairo --version
kairo status
```

`kairo status` reports `appRunning: false` when only the CLI is being run. Launch the desktop application to start the runtime.

## Normal GUI and CLI Usage

Launch Kairo from the desktop menu, or run `/opt/Kairo/kairo` directly. Do not pass `--no-sandbox`; packaged launches use the setuid sandbox helper installed by the package.

Common CLI operations against a running desktop app:

```bash
kairo status
kairo repo add --path /absolute/path/to/repository
kairo worktree create --repo path:/absolute/path/to/repository --name my-task --branch my-task
kairo terminal create --worktree path:/absolute/path/to/worktree --title SHELL
kairo terminal send --terminal <handle> --text 'npm test' --enter
kairo terminal read --terminal <handle> --screen
kairo agent launch --agent opencode --worktree path:/absolute/path/to/worktree --prompt 'Describe the change'
```

The CLI discovers a desktop runtime through the profile's `orca-runtime.json`. It reads `ORCA_USER_DATA_PATH` for the profile path; it does not take Electron's `--user-data-dir`. Use both when you intentionally run an isolated desktop instance:

```bash
/opt/Kairo/kairo --user-data-dir=/tmp/kairo-profile
ORCA_USER_DATA_PATH=/tmp/kairo-profile kairo status
```

Terminal sessions are hosted by the profile-owned terminal daemon. Quitting the desktop application intentionally leaves the daemon and its sessions running; reopening the same profile reconnects them. Do not treat that survival as a failed shutdown. Closing the window exits the desktop process, while the daemon remains until its sessions end or it is replaced.

Check renderer sandboxing on a running packaged app:

```bash
pgrep -af '/opt/Kairo/kairo --type=renderer'
grep -E 'Seccomp|NoNewPrivs' /proc/<renderer-pid>/status
```

A packaged renderer reports `Seccomp: 2` and `NoNewPrivs: 1`, and its command line includes `--enable-sandbox` with no `--no-sandbox` flag.

## Secure Development Launch

`pnpm dev` normally uses Electron from `node_modules`, whose sandbox helper is not setuid. Point Chromium at the packaged, root-owned helper and use a copied Electron runtime so a package-manager operation cannot replace the executable underneath a running session.

```bash
export CHROME_DEVEL_SANDBOX=/opt/Kairo/chrome-sandbox
export ELECTRON_EXEC_PATH="$HOME/.cache/kairo-dev-sandbox/electron-runtime/electron"
export ORCA_BACKGROUND_LAUNCH=1
pnpm dev
```

Run Electron UI checks on an isolated display (for example Xvfb) or under the repository's background-launch policy. Do not use `--no-sandbox`, disable user namespaces, or add `--disable-setuid-sandbox` to make a launch succeed.

## Recreate the Temporary Development Runtime

The copied runtime is disposable and must match the Electron version in `node_modules`. Recreate it after an Electron upgrade or when the cache is removed, and always delete the copy's own sandbox helper:

```bash
rm -rf "$HOME/.cache/kairo-dev-sandbox/electron-runtime"
mkdir -p "$HOME/.cache/kairo-dev-sandbox"
cp -a node_modules/electron/dist "$HOME/.cache/kairo-dev-sandbox/electron-runtime"
rm -f "$HOME/.cache/kairo-dev-sandbox/electron-runtime/chrome-sandbox"
test -x "$HOME/.cache/kairo-dev-sandbox/electron-runtime/electron"
test ! -e "$HOME/.cache/kairo-dev-sandbox/electron-runtime/chrome-sandbox"
```

Do not skip the `rm`. Chromium looks for a helper beside the executable first, and the copied helper is owned by the user without the setuid bit, so a launch aborts with `FATAL:sandbox/linux/suid/client/setuid_sandbox_host.cc: The SUID sandbox helper binary was found, but is not configured correctly` even when `CHROME_DEVEL_SANDBOX` is set. Removing the copy leaves the packaged helper as the only candidate, which is why the zygote process appears as `/opt/Kairo/chrome-sandbox <runtime>/electron --type=zygote`.

Keep `CHROME_DEVEL_SANDBOX` pointed at `/opt/Kairo/chrome-sandbox`. Never create a setuid-root helper in a user-writable development directory — not the cache above, not `node_modules`, not a worktree or home directory. A setuid-root binary that the developer can overwrite is a privilege-escalation hole, because any process running as that user can replace the file and then execute it as root. Never `chmod 4755` a copied helper, and never copy a setuid helper out of `/opt/Kairo`; the package owns the only supported instance.

### Development helper compatibility

The installed helper and the development Electron version are a matched pair and must come from the same Electron/Chromium release. The helper is built with Chromium, speaks the sandbox protocol of that build, and is not interchangeable across versions; a mismatched helper aborts the launch at best and gives misleading renderer failures at worst. Before debugging renderer or sandbox behavior, confirm the runtime, cache, and installed package agree:

```bash
cat node_modules/electron/dist/version
cat "$HOME/.cache/kairo-dev-sandbox/electron-runtime/version"
strings -a /opt/Kairo/kairo | grep -m1 -E '^Chrome/[0-9]'
strings -a "$HOME/.cache/kairo-dev-sandbox/electron-runtime/electron" | grep -m1 -E '^Chrome/[0-9]'
```

The two Electron versions and the two `Chrome/<version>` lines must match. If they do not, the installed DEB and the checkout describe different Electron builds. Install the DEB built from the checkout under development, or check out the commit the installed DEB was built from, then recreate the copied runtime. Do not point `CHROME_DEVEL_SANDBOX` at a helper from a different package version to work around a mismatch.

The validated pair for the 1.4.214 package is Electron `45.4.1` with Chromium `156.0.8078.100`. With that pair and the copy's helper removed, the development renderer reports `Seccomp: 2`, `NoNewPrivs: 1`, and `--enable-sandbox` with no `--no-sandbox` flag.

## Interrupting an Agent Turn

`kairo terminal send --interrupt` appends a raw Ctrl-C (`0x03`) to the terminal input. It is terminal input, not a provider-aware cancel: a TUI that treats Ctrl-C as quit will exit, even while a turn is running. OpenCode is one such TUI; interrupting it that way closes the interface instead of cancelling the turn.

Cancel an OpenCode turn with Escape instead:

```bash
kairo terminal send --terminal <handle> --text $'\x1b'
```

Use the key the provider documents for other terminal agents (commonly Escape), and the Stop control for chat surfaces, which uses the provider's own cancellation path. Do not add `--enter` to a control-character send.

Kairo has provider-aware cancellation for structured chat sessions, but `terminal send --interrupt` does not select it per pane. Provider-aware terminal interruption is recorded as a Phase III gap; until it exists, the commands above are the supported procedure.

## Known Linux Limitations

- Linux has no system tray by design. `createSystemTray` returns `null` on Linux; Windows and macOS use the tray. The app window closes the desktop process.
- The application updater is dormant. `publish` is `null` in the packaging configuration, no `app-update.yml` is shipped, and automatic updates report `updater-unavailable`. Upgrade with the DEB procedure above.
- Orca Relay is unavailable in Kairo builds. Mobile pairing uses the direct LAN or Tailscale path; no cloud relay is used.
- Mobile pairing requires a real device. Generating the pairing QR on the desktop does not prove client compatibility.
- Remote runtime installation requires an explicitly configured SSH host. Kairo does not import Orca remote hosts or credentials.
- Some upstream product strings remain in CLI help, settings, skill descriptions, templates, and documentation. Treat this as branding debt, not as a reason to invoke `orca`; `/usr/bin/orca` on many Linux systems is the GNOME screen reader.
- New profiles create worktrees under `~/kairo/workspaces`. A profile that recorded the older `~/orca/workspaces` default, or an explicit directory, keeps its recorded root; existing Orca worktrees are never moved, deleted, or adopted automatically.
- New terminal daemons run in `kairo-daemon-<nonce>.scope`. Daemons started by Kairo 1.4.214 or earlier may remain in `orca-daemon-<nonce>.scope` until they are replaced; Kairo reconnects to them through the profile socket and does not stop a scope unless a verified daemon process is inside it. An independently installed Orca can own an `orca-daemon-*` scope, so that prefix is not treated as Kairo's.
- Codex installed through a shell-managed path such as fnm or nvm is discovered from the version manager's default alias, so `kairo agent installed` and `kairo agent hooks status` agree with `kairo agent launch --agent codex`. A CLI that is active only in a non-default shell version still needs an explicit command under Settings → Agents or a Kairo terminal started in that shell.
- Provider availability depends on the provider's own authentication, quota, and account state. Kairo can launch a provider that then refuses the turn because of billing or usage limits.

## Safe Rollback and Profile Preservation

The DEB uninstall removes only package-owned files under `/opt/Kairo` and the `/usr/bin/kairo` symlink it owns. It does not remove user profiles, `~/.kairo`, or provider configuration.

To roll back:

1. Quit the desktop application.
2. Keep a copy of the profile and Kairo home:

   ```bash
   cp -a ~/.config/Kairo ~/.config/Kairo.rollback
   cp -a ~/.kairo ~/.kairo.rollback
   ```

3. Install the previous DEB with `sudo apt install ./kairo_<previous>_amd64.deb`.
4. Launch the previous build and verify `kairo status` and the expected workspace list.
5. Reopen terminals and agents only after confirming the profile was read correctly.

Restore a profile backup only while the application is stopped. Terminal daemons hold profile-owned sockets and history; starting an older build while a newer daemon is still running can leave its sessions unreachable until the daemon is replaced or its sessions end.

## Verification Checklist

```bash
dpkg -s kairo | grep -E '^(Package|Version|Vendor|Homepage):'
kairo --version
kairo status
readlink -f /usr/bin/kairo
stat -c '%a %U %G' /opt/Kairo/chrome-sandbox
pgrep -af '/opt/Kairo/kairo --type=renderer'
```

For an isolated acceptance profile, also confirm that `~/.config/Kairo` is not created, that `~/.config/orca` and `~/.config/orca-dev` keep their original contents, and that no updater or telemetry endpoint appears in a fresh network capture.
