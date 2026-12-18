/**
 * A WSL bridge pane's process exit, when its whole distro is gone (`wsl --terminate`, a shutdown
 * or a crash), is host loss, not the shell exiting: like a daemon crash, the pane keeps its tab
 * and history and cold-restores later. `wsl.exe` reports such an exit as an ordinary code (1),
 * so only the running list, and the distro's boot id when a user act booted it again first, tells
 * it from a shell's own `exit`.
 */
import {
  confirmWslRunningReadAnchor,
  WSL_STOP_CONFIRM_MAX_WAIT_MS,
  readConfirmedRunningWslDistros,
  settledWslRunningReadAnchor,
  wasWslDistroStartedByActSince,
  type WslRunningDistrosRead
} from '../../../wsl/discovery/wsl-background-distro-gate'

/** The code a synthetic host-loss exit carries, as after a daemon crash. */
export const WSL_DISTRO_LOSS_EXIT_CODE = -1

// Each list of a non-zero bridge exit gives wsl.exe this long before its retry; a clean exit 0 skips it.
const WSL_EXIT_CHECK_FIRST_MS = 3_000
// One retry past the failure backoff when a read can't answer. A list naming the distro is read
// again past each stop's confirm window, waiting until at most WSL_STOP_CONFIRM_MAX_WAIT_MS (15 s)
// after the first read: the tab closes within about 15 s, or about 10 + 15 + 10 s if wsl.exe wedges.
const WSL_EXIT_CHECK_TOTAL_MS = 10_000

export type ReadRunningWslDistros = (options: {
  startedAfter?: number
  bypassFailureBackoff?: boolean
}) => Promise<WslRunningDistrosRead>

/** What the running list said about the distro after a bridge exit. */
export type WslBridgeExitVerdict = 'lost' | 'running' | 'unavailable'

/**
 * Lost only when a running list confirmed after the exit lacks the distro. The probe is the shared,
 * coalesced `wsl --list --running` (it never boots): a terminate that exits many panes costs one
 * spawn, and a probe already in flight from before the exit (which may predate the distro's boot)
 * gets one fresh probe after it. A read that can't answer is retried once; still unavailable or
 * late means unchanged: the exit stays an exit. A list naming the distro inside the stop's confirm
 * window (`wsl --terminate` takes seconds) is read again once that window has passed.
 */
export async function checkWslBridgeDistro(
  distro: string,
  exitAt: number,
  readRunning: ReadRunningWslDistros = readConfirmedRunningWslDistros,
  { firstMs = WSL_EXIT_CHECK_FIRST_MS, totalMs = WSL_EXIT_CHECK_TOTAL_MS } = {}
): Promise<WslBridgeExitVerdict> {
  // WSL keeps listing a stopping distro for a moment; a read inside that window would say 'running'.
  const startedAfter = await settledWslRunningReadAnchor(distro, exitAt)
  const key = distro.trim().toLowerCase()
  const names = (running: WslRunningDistrosRead): boolean =>
    running.status === 'confirmed' &&
    running.distros.some((candidate) => candidate.trim().toLowerCase() === key)
  let anchor = startedAfter
  let running = await readAnswered(anchor, readRunning, firstMs, totalMs)
  // A later exit of the distro noted while this waited moves its window on: wait that out too, up
  // to the cap. Exits still coming then prove nothing: an ordinary exit, with no boot-id read.
  const waitUntil = performance.now() + WSL_STOP_CONFIRM_MAX_WAIT_MS
  while (names(running)) {
    const confirmAfter = await confirmWslRunningReadAnchor(distro, anchor, waitUntil)
    if (confirmAfter === 'capped') {
      return 'unavailable'
    }
    if (confirmAfter === undefined) {
      break
    }
    anchor = confirmAfter
    running = await readAnswered(anchor, readRunning, firstMs, totalMs)
  }
  if (running.status !== 'confirmed') {
    return 'unavailable'
  }
  return names(running) ? 'running' : 'lost'
}

async function readAnswered(
  startedAfter: number | undefined,
  readRunning: ReadRunningWslDistros,
  firstMs: number,
  totalMs: number
): Promise<WslRunningDistrosRead> {
  const startedAt = performance.now()
  const running = await readWithin(() => readRunning({ startedAfter }), firstMs)
  if (running.status === 'confirmed') {
    return running
  }
  const remainingMs = totalMs - (performance.now() - startedAt)
  return remainingMs > 0
    ? readWithin(() => readRunning({ startedAfter, bypassFailureBackoff: true }), remainingMs)
    : running
}

async function readWithin(
  read: () => Promise<WslRunningDistrosRead>,
  timeoutMs: number
): Promise<WslRunningDistrosRead> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<WslRunningDistrosRead>((resolve) => {
    timer = setTimeout(() => resolve({ status: 'unavailable' }), timeoutMs)
  })
  try {
    return await Promise.race([
      read().catch((): WslRunningDistrosRead => ({ status: 'unavailable' })),
      timedOut
    ])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The verdict for a bridge exit. The boot id, which tells a distro booted again since the pane's
 * spawn, is read only once a user act (a WSL terminal spawn) has woken the distro since the exit:
 * reading it execs into the distro, which would boot one the user just terminated. Without such a
 * wake, a terminate and reboot by something else reads as 'running' (the exit stays an exit).
 */
export async function classifyWslBridgeExit(
  distro: string,
  exitAt: number,
  readRunning: ReadRunningWslDistros | undefined,
  rebootedSinceSpawn: () => Promise<boolean>,
  wokenSince: (distro: string, since: number) => boolean = wasWslDistroStartedByActSince
): Promise<WslBridgeExitVerdict | 'rebooted'> {
  const verdict = await checkWslBridgeDistro(distro, exitAt, readRunning)
  return verdict === 'running' && wokenSince(distro, exitAt) && (await rebootedSinceSpawn())
    ? 'rebooted'
    : verdict
}
