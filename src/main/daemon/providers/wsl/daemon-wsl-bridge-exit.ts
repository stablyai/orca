/**
 * A WSL bridge pane's process exit, when its whole distro is gone (`wsl --terminate`, a shutdown
 * or a crash), is host loss, not the shell exiting: like a daemon crash, the pane keeps its tab
 * and history and cold-restores later. `wsl.exe` reports such an exit as an ordinary code (1),
 * so only the running list, and the distro's boot id when a user act booted it again first, tells
 * it from a shell's own `exit`.
 */
import {
  readConfirmedRunningWslDistros,
  settledWslRunningReadAnchor,
  wasWslDistroWokenSince,
  type WslRunningDistrosRead
} from '../../../wsl/discovery/wsl-background-distro-gate'

/** The code a synthetic host-loss exit carries, as after a daemon crash. */
export const WSL_DISTRO_LOSS_EXIT_CODE = -1

// Every bridge exit, a user's own `exit` too, waits on this before its tab reacts: keep it short.
const WSL_EXIT_CHECK_FIRST_MS = 3_000
// One retry past the failure backoff when the first read can't answer; a wedged wsl.exe costs this.
const WSL_EXIT_CHECK_TOTAL_MS = 10_000
// `wsl --terminate` takes seconds and WSL lists the distro until it is done: a 'running' answer
// right after an exit is re-listed once this much later before it is trusted.
const WSL_TERMINATE_RELIST_MS = 3_000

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
 * late means unchanged: the exit stays an exit.
 */
export async function checkWslBridgeDistro(
  distro: string,
  exitAt: number,
  readRunning: ReadRunningWslDistros = readConfirmedRunningWslDistros,
  { firstMs = WSL_EXIT_CHECK_FIRST_MS, totalMs = WSL_EXIT_CHECK_TOTAL_MS } = {}
): Promise<WslBridgeExitVerdict> {
  // WSL keeps listing a stopping distro for a moment; a read inside that window would say 'running'.
  const startedAfter = await settledWslRunningReadAnchor(distro, exitAt)
  const startedAt = performance.now()
  let running = await readWithin(() => readRunning({ startedAfter }), firstMs)
  if (running.status !== 'confirmed') {
    const remainingMs = totalMs - (performance.now() - startedAt)
    running =
      remainingMs > 0
        ? await readWithin(
            () => readRunning({ startedAfter, bypassFailureBackoff: true }),
            remainingMs
          )
        : running
  }
  if (running.status !== 'confirmed') {
    return 'unavailable'
  }
  const key = distro.trim().toLowerCase()
  return running.distros.some((candidate) => candidate.trim().toLowerCase() === key)
    ? 'running'
    : 'lost'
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
 * The verdict for a bridge exit. A 'running' answer right after the exit may be a distro still
 * terminating, so it is listed once more after WSL_TERMINATE_RELIST_MS. The boot id, which tells a
 * distro booted again since the pane's spawn, is read only once a user act (a WSL terminal spawn)
 * has woken the distro since the exit: reading it execs into the distro, which would boot a
 * distro the user just terminated. Without such a wake, a terminate and reboot by something else
 * inside the window reads as 'running' (the exit stays an exit).
 */
export async function classifyWslBridgeExit(
  distro: string,
  exitAt: number,
  readRunning: ReadRunningWslDistros | undefined,
  rebootedSinceSpawn: () => Promise<boolean>,
  {
    relistMs = WSL_TERMINATE_RELIST_MS,
    wokenSince = wasWslDistroWokenSince
  }: { relistMs?: number; wokenSince?: (distro: string, since: number) => boolean } = {}
): Promise<WslBridgeExitVerdict | 'rebooted'> {
  let verdict = await checkWslBridgeDistro(distro, exitAt, readRunning)
  if (verdict === 'running' && !wokenSince(distro, exitAt)) {
    await new Promise((resolve) => setTimeout(resolve, relistMs))
    verdict = await checkWslBridgeDistro(distro, performance.now(), readRunning)
  }
  if (verdict !== 'running' || !wokenSince(distro, exitAt)) {
    return verdict
  }
  return (await rebootedSinceSpawn()) ? 'rebooted' : 'running'
}
