# Installing `orcad` launchd services (macOS)

This runbook installs the two isolated `orcad` daemons used by Quibo's Orca wrapper on macOS:

| LaunchAgent label                    | Profile       | Endpoint               | Mode                                                                        |
| ------------------------------------ | ------------- | ---------------------- | --------------------------------------------------------------------------- |
| `com.quibo.orcad.qb-personal`        | `qb-personal` | `ws://127.0.0.1:17742` | Active                                                                      |
| `com.quibo.orcad.lh-prod.watch-only` | `lh-prod`     | `ws://127.0.0.1:17741` | Watch-only (`QUIBO_LH_RUN_AGENTS=0`, `QUIBO_NOTION_READ_ONLY=1`, Slack off) |

Both services bind strictly to `127.0.0.1` with `--no-pairing --refuse-public`, disable Orca Cloud (`ORCA_CLOUD_DISABLED=1`), and run with `Umask` `63` (`0077` octal) so their data directories and local Unix sockets stay owner-only.

## Prerequisites

- **Pinned Node runtime: Node `24.22.3` (ABI `137`)**
  - `orcad`'s native modules (`node-pty`, `@parcel/watcher`, `better-sqlite3`) are built against the pinned Node runtime defined in `src/shared/node-runtime/node-runtime-pin.ts` (`NODE_RUNTIME_PIN.version = '24.22.3'`).
  - Running `orcad.js` with a different system Node version (for example `v24.12.0` from `fnm` or Homebrew) will fail to load native addons or break PTY spawning.
  - `pnpm run build:orcad` populates the pinned Node binary in `out/node-runtime-cache/` (or reuse an existing cached copy from a release checkout such as `~/quibo-release/out/node-runtime-cache/`).

## 1. Build `orcad` (including the mobile web bundle)

`build:orcad` requires a fresh mobile web bundle before packaging `out/orcad/`. Run both steps from the repository root:

```bash
pnpm run build:mobile-web
pnpm run build:orcad
```

This produces:

- `out/orcad/orcad.js` plus its sibling worker entries and `node_modules/`
- `out/node-runtime-cache/node-<sha256>/bin/node` (Node `24.22.3`, ABI `137`)

## 2. Stage the runtime and profile directories

Copy the built `orcad` runtime and the pinned Node `24.22.3` binary into `~/Library/Application Support/Quibo Orcad/`:

```bash
ORCAD_ROOT="$HOME/Library/Application Support/Quibo Orcad"
mkdir -p "$ORCAD_ROOT/runtime" "$ORCAD_ROOT/runtimes" \
  "$ORCAD_ROOT/qb-personal" "$ORCAD_ROOT/lh-prod" \
  "$HOME/Library/Logs/Quibo Orcad"
chmod 700 "$ORCAD_ROOT" "$ORCAD_ROOT/qb-personal" "$ORCAD_ROOT/lh-prod"

# Copy built orcad runtime
rsync -a --delete out/orcad/ "$ORCAD_ROOT/runtime/"

# Copy the pinned Node 24.22.3 runtime from out/node-runtime-cache
NODE_RUNTIME_DIR="$(ls -d out/node-runtime-cache/node-* | head -n 1)"
rsync -a "$NODE_RUNTIME_DIR" "$ORCAD_ROOT/runtimes/"
ORCAD_NODE_BIN="$ORCAD_ROOT/runtimes/$(basename "$NODE_RUNTIME_DIR")/bin/node"

# Verify Node 24.22.3
"$ORCAD_NODE_BIN" -v
```

## 3. Render and install the LaunchAgent plists

Replace the template placeholders (`__HOME__`, `__NODE_BIN_DIR__`, `__QUIBO_ORCAD_NODE_BIN__`, and `__LH_NOTION_DATABASE_ID__`) and copy the plists into `~/Library/LaunchAgents/`:

```bash
NODE_BIN_DIR="$(dirname "$(command -v node)")"
LH_NOTION_DB_ID="<your-lh-notion-database-id>"

for tpl in \
  docs/quibo/orca-wrap/launchd/com.quibo.orcad.qb-personal.plist.example \
  docs/quibo/orca-wrap/launchd/com.quibo.orcad.lh-prod.watch-only.plist.example; do
  dest="$HOME/Library/LaunchAgents/$(basename "$tpl" .example)"
  sed \
    -e "s|__HOME__|$HOME|g" \
    -e "s|__NODE_BIN_DIR__|$NODE_BIN_DIR|g" \
    -e "s|__QUIBO_ORCAD_NODE_BIN__|$ORCAD_NODE_BIN|g" \
    -e "s|__LH_NOTION_DATABASE_ID__|$LH_NOTION_DB_ID|g" \
    "$tpl" > "$dest"
  plutil -lint "$dest"
done
```

## 4. Bootstrap and verify with `launchctl`

```bash
USER_UID="$(id -u)"

# Bootstrap both LaunchAgents (bootout first if updating an existing plist)
launchctl bootstrap "gui/$USER_UID" "$HOME/Library/LaunchAgents/com.quibo.orcad.qb-personal.plist"
launchctl bootstrap "gui/$USER_UID" "$HOME/Library/LaunchAgents/com.quibo.orcad.lh-prod.watch-only.plist"

# Check status
launchctl list | grep com.quibo.orcad

# Verify readiness logs (should show Bound endpoint, Node 24.22.3 ABI 137, relay offline, Pairing unavailable)
tail -n 15 "$HOME/Library/Logs/Quibo Orcad/qb-personal.log"
tail -n 15 "$HOME/Library/Logs/Quibo Orcad/lh-prod.log"
```

To restart after updating `runtime/`:

```bash
USER_UID="$(id -u)"
launchctl kickstart -k "gui/$USER_UID/com.quibo.orcad.qb-personal"
launchctl kickstart -k "gui/$USER_UID/com.quibo.orcad.lh-prod.watch-only"
```

To stop and unload:

```bash
USER_UID="$(id -u)"
launchctl bootout "gui/$USER_UID/com.quibo.orcad.qb-personal"
launchctl bootout "gui/$USER_UID/com.quibo.orcad.lh-prod.watch-only"
```
