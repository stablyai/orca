import { setTimeout as delay } from 'node:timers/promises'
import {
  WSL_SLOW_START_CHANNEL,
  type WslSlowStartNotice
} from '../../../shared/terminal/pty/wsl-slow-start-notice'
import { broadcastToAllWindows } from '../../host/full-window-broadcast-port'
import { WSL_CODEX_RUNTIME_HOME_SEGMENTS } from '../../pty/shell-startup/codex-home-wsl-env'
import { runWslProcess } from '../../wsl/execution/wsl-runner'
import { LegacyWslInspectNotStartedError } from './legacy-wsl-runtime-auth-inspect-outcome'
import type { PaneStartWatch } from './pane-start-watch'

// With the inspect's own 5 s, 45 s. The slow starts reported in #53572 take about 30 s per wsl.exe.
const WAIT_MS = 40_000
const NOTHING_TO_MOVE = 'ORCA_NO_OLD_CODEX_LOGIN'
const DRAIN_NEEDED = 'ORCA_OLD_CODEX_LOGIN'

// Reads only, the paths the drain reads. Anything it can't see into counts as a login to move.
const FIND_OLD_LOGIN_SCRIPT = `
answer() { echo "$1"; exit 0; }
# has <dir> <name>...: whether that path below <dir> exists. Only a listing without the name proves
# it does not; a folder that can't be listed, or a lookup that disagrees, answers "drain".
has() {
  at=$1
  shift
  for name in "$@"; do
    names=$(ls -a "$at/" 2>/dev/null) || answer ${DRAIN_NEEDED}
    printf '%s\\n' "$names" | grep -Fxiq -e "$name"
    found=$?
    at=$at/$name
    [ $found = 0 ] && continue
    [ $found = 1 ] && [ ! -e "$at" ] && [ ! -L "$at" ] || answer ${DRAIN_NEEDED}
    return 1
  done
}
unset QUOTING_STYLE
guest_home=$1
# The drain resolves ".." before links, so it could look elsewhere.
case "$guest_home/" in */../*) answer ${DRAIN_NEEDED} ;; esac
shift
has "$guest_home" "$@" || answer ${NOTHING_TO_MOVE}
root=$at
no_leftovers() {
  for leftover in source live-source destination destination-path session-links session-commit session-stage; do
    ! has "$root" "direct-home-auth-drain-v1.json.orca-drain-$leftover" || answer ${DRAIN_NEEDED}
  done
}
# Before and after: a drain running meanwhile turns one into the other, either way.
no_leftovers
! has "$root" home auth.json || answer ${DRAIN_NEEDED}
! has "$root" active wsl home auth.json || answer ${DRAIN_NEEDED}
no_leftovers
answer ${NOTHING_TO_MOVE}
`

/**
 * Waits for a slow WSL start in the pane that needs it, which says so. Resolves to whether an old
 * Codex login may need moving first; rejects with the drain's `error` when that was no slow start or
 * WSL never answers, and as soon as `watch` ends the start.
 */
export async function waitForSlowWslStart(args: {
  watch: PaneStartWatch
  distro: string
  guestHomeLinuxPath: string
  error: unknown
}): Promise<{ drainNeeded: boolean }> {
  const { watch } = args
  const { paneKey, signal } = watch
  if (!(args.error instanceof LegacyWslInspectNotStartedError)) {
    throw args.error
  }
  signal.throwIfAborted()
  watch.waited = true
  const notify = (waiting: boolean): void =>
    broadcastToAllWindows(WSL_SLOW_START_CHANNEL, { paneKey, waiting } satisfies WslSlowStartNotice)
  notify(true)
  try {
    const deadline = performance.now() + WAIT_MS
    for (;;) {
      const timeoutMs = deadline - performance.now()
      if (timeoutMs <= 0) {
        throw args.error
      }
      const result = await runWslProcess({
        distro: args.distro,
        loginPath: 'none',
        script: FIND_OLD_LOGIN_SCRIPT,
        args: [args.guestHomeLinuxPath, ...WSL_CODEX_RUNTIME_HOME_SEGMENTS.slice(0, -1)],
        timeoutMs,
        maxOutputBytes: 1024,
        signal
      }).catch(() => null)
      signal.throwIfAborted()
      if (result?.code === 0 && !result.timedOut) {
        const nothing = !result.outputTruncated && result.stdout.trim() === NOTHING_TO_MOVE
        return { drainNeeded: !nothing }
      }
      // A distro whose wsl.exe was killed while it booted refuses calls for some seconds.
      await delay(Math.min(1_000, Math.max(0, deadline - performance.now())), undefined, {
        signal
      }).catch(() => {})
      signal.throwIfAborted()
    }
  } finally {
    notify(false)
  }
}
