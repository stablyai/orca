import { setTimeout as delay } from 'node:timers/promises'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import {
  WSL_SLOW_START_CHANNEL,
  type WslSlowStartNotice
} from '../../../shared/terminal/pty/wsl-slow-start-notice'
import { broadcastToAllWindows } from '../../host/full-window-broadcast-port'
import { refuseClosedPaneSpawn } from '../../ipc/pty/ipc/closed-pane-spawn-refusal'
import { LocalPtyHostShuttingDownError } from '../../ipc/pty/provider/local-startup-promises'
import type { Store } from '../../persistence/loading-store/store'
import { onPaneFenced } from '../../persistence/terminal-topology/pane-ownership/closed-pane-binding-fence'
import { WSL_CODEX_RUNTIME_HOME_SEGMENTS } from '../../pty/shell-startup/codex-home-wsl-env'
import {
  isCallerAwaitedTab,
  onCallerAwaitedTab
} from '../../runtime/terminal/view/caller-awaited-tabs'
import { onHostShutdown } from '../../startup/quit/host-shutdown-state'
import { runWslProcess } from '../../wsl/execution/wsl-runner'
import { LegacyWslInspectNotStartedError } from './legacy-wsl-runtime-auth-inspect-outcome'

// With the inspect's own 5 s, 45 s. The slow starts reported in #53572 take about 30 s per wsl.exe.
const WAIT_MS = 40_000
const NOTHING_TO_MOVE = 'ORCA_NO_OLD_CODEX_LOGIN'
const DRAIN_NEEDED = 'ORCA_OLD_CODEX_LOGIN'

// Reads only. Anything it can't see into counts as a login to move.
const FIND_OLD_LOGIN_SCRIPT = `
needed() { echo ${DRAIN_NEEDED}; exit 0; }
dir=$1
shift
for name in "$@"; do
  [ -d "$dir" ] && [ -x "$dir" ] || needed
  if [ ! -e "$dir/$name" ] && [ ! -L "$dir/$name" ]; then
    echo ${NOTHING_TO_MOVE}
    exit 0
  fi
  dir=$dir/$name
done
found=$(find -L "$dir" -maxdepth 4 \\( -name auth.json -o -name '*.orca-drain-*' \\) 2>/dev/null) || needed
[ -z "$found" ] || needed
echo ${NOTHING_TO_MOVE}
`

/**
 * Waits for a slow WSL start in the pane that needs it, which says so. Resolves to whether an old
 * Codex login may need moving first; rejects with the drain's `error` when that was no slow start or
 * WSL never answers, and once the pane closes or Orca quits.
 */
export async function waitForSlowWslStart(args: {
  store: Store
  paneKey: string
  distro: string
  guestHomeLinuxPath: string
  error: unknown
}): Promise<{ drainNeeded: boolean }> {
  const { store, paneKey } = args
  const pane = parsePaneKey(paneKey)
  const slowStart = args.error instanceof LegacyWslInspectNotStartedError
  if (!slowStart || !pane || isCallerAwaitedTab(pane.tabId)) {
    throw args.error
  }
  const left = new AbortController()
  const leaveIfClosed = (): void => {
    try {
      refuseClosedPaneSpawn(store, pane.tabId, pane.leafId)
    } catch (error) {
      left.abort(error)
    }
  }
  const forgets = [
    onPaneFenced((closed) => closed === paneKey && leaveIfClosed()),
    onCallerAwaitedTab((tabId) => tabId === pane.tabId && left.abort(args.error)),
    onHostShutdown(() => left.abort(new LocalPtyHostShuttingDownError()))
  ]
  const notify = (waiting: boolean): void =>
    broadcastToAllWindows(WSL_SLOW_START_CHANNEL, { paneKey, waiting } satisfies WslSlowStartNotice)
  notify(true)
  leaveIfClosed()
  try {
    const deadline = performance.now() + WAIT_MS
    for (;;) {
      const timeoutMs = deadline - performance.now()
      if (timeoutMs <= 0) {
        throw args.error
      }
      const { stdout } = await runWslProcess({
        distro: args.distro,
        loginPath: 'none',
        script: FIND_OLD_LOGIN_SCRIPT,
        args: [args.guestHomeLinuxPath, ...WSL_CODEX_RUNTIME_HOME_SEGMENTS.slice(0, -1)],
        timeoutMs,
        maxOutputBytes: 1024,
        signal: left.signal
      })
      left.signal.throwIfAborted()
      if (stdout.includes(NOTHING_TO_MOVE) || stdout.includes(DRAIN_NEEDED)) {
        return { drainNeeded: !stdout.includes(NOTHING_TO_MOVE) }
      }
      // A distro whose wsl.exe was killed while it booted refuses calls for some seconds.
      await delay(1_000, undefined, { signal: left.signal }).catch(() => {})
      left.signal.throwIfAborted()
    }
  } finally {
    forgets.forEach((forget) => forget())
    notify(false)
  }
}
