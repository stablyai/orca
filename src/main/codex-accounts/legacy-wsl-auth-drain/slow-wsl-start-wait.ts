import { posix as pathPosix } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  WSL_SLOW_START_CHANNEL,
  type WslSlowStartNotice
} from '../../../shared/terminal/pty/wsl-slow-start-notice'
import { broadcastToAllWindows } from '../../host/full-window-broadcast-port'
import { isWslHostFailureExitCode } from '../../wsl/execution/wsl-process-failure'
import { runWslProcess } from '../../wsl/execution/wsl-runner'
import { noteKilledWslBoot, noteWslAnswered } from './killed-wsl-boot'
import {
  LEGACY_WSL_AUTH_LOOK_ARGS,
  LEGACY_WSL_AUTH_LOOK_SCRIPT,
  NO_SIGN_IN
} from './legacy-wsl-auth-look'
import { LegacyWslInspectNotStartedError } from './legacy-wsl-runtime-auth-inspect-outcome'
import type { PaneStartWatch } from './pane-start-watch'

// With the inspect's own 5 s, 45 s. The slow starts reported in #53572 take about 30 s per wsl.exe.
const WAIT_MS = 40_000
const WSL_ANSWERED = 'ORCA_WSL_ANSWERED'
/** The look in the home the drain uses; $4: that home. */
const LOOK_SCRIPT = `HOME="$4"; echo ${WSL_ANSWERED}${LEGACY_WSL_AUTH_LOOK_SCRIPT}`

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
  watch.waited = 'start'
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
        script: LOOK_SCRIPT,
        args: [...LEGACY_WSL_AUTH_LOOK_ARGS, args.guestHomeLinuxPath],
        timeoutMs,
        maxOutputBytes: 1024,
        signal
      }).catch(() => null)
      const lines = result?.stdout.split(/\r?\n/) ?? []
      if (lines.includes(WSL_ANSWERED)) {
        noteWslAnswered(args.distro)
      } else if (result?.timedOut || (signal.aborted && !isWslHostFailureExitCode(result?.code))) {
        noteKilledWslBoot(args.distro, true)
      }
      signal.throwIfAborted()
      if (result && !result.timedOut && lines.includes(WSL_ANSWERED)) {
        if (result.code !== 0) {
          // It can't see into the old home, and the drain could take that for an empty one.
          throw args.error
        }
        // The drain resolves ".." before links, so it could look elsewhere.
        const elsewhere = pathPosix.normalize(args.guestHomeLinuxPath) !== args.guestHomeLinuxPath
        return { drainNeeded: elsewhere || !lines.includes(NO_SIGN_IN) }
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
