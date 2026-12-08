import { readWslDistroRunningState } from '../../../wsl/discovery/wsl-background-distro-gate'
import { wslDistroHoldMessage } from '../../../../shared/remote-runtime/wsl-hosts/wsl-distro-stopped-hold'
import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'
import { wslMappedDriveDistroForPath } from '../../../wsl/filesystem/wsl-mapped-drive-last-known'
import { reverifyWslMappedDrive } from '../../../wsl/filesystem/wsl-mapped-drive-verification'

/** A probe started this close before a hold still counts as that spawn's own read. */
const WSL_HOLD_READ_ANCHOR_SLACK_MS = 1
/** Even this spawn's own read goes stale: a daemon respawn or a session lock can sit between holds. */
export const WSL_HOLD_READ_MAX_AGE_MS = 2_000

/** The anchor a spawn's first hold reads after; later holds of the same spawn reuse that read. */
export function wslHoldReadAnchor(): number {
  return performance.now() - WSL_HOLD_READ_ANCHOR_SLACK_MS
}

/**
 * Launch restore, a reload, a remount or main's background start (orchestration, automations,
 * recovery) the user did not ask for would start a stopped distro's `wsl.exe` (E9). It starts
 * only when a settled read proves the distro running; a stopped or unanswered read holds it
 * until the user's Start.
 */
export async function holdPassiveRestoreOfStoppedWslDistro(
  opts: Pick<
    PtySpawnOptions,
    | 'wslPassiveRestore'
    | 'wslBackgroundStart'
    | 'wslHoldReadAnchor'
    | 'sessionId'
    | 'isNewSession'
    | 'attachOnly'
    | 'cwd'
  >,
  sessionDistro: string | undefined
): Promise<void> {
  // A Windows shell in a drive mapped to a distro share boots that distro just by starting there.
  const mappedDistro = sessionDistro ? null : wslMappedDriveDistroForPath(opts.cwd ?? '')
  const wslDistro = sessionDistro ?? mappedDistro ?? undefined
  const passiveRestore =
    opts.wslPassiveRestore === true && Boolean(opts.sessionId) && opts.isNewSession !== true
  // Background work holds fresh starts too: a new session's `wsl.exe` starts the distro as well.
  if (!wslDistro || opts.attachOnly === true || !(passiveRestore || opts.wslBackgroundStart)) {
    return
  }
  // Without this spawn's anchor the read is fresh; a noted stop or wake still raises the floor.
  const readState = (distro: string) =>
    readWslDistroRunningState(distro, {
      ...(opts.wslHoldReadAnchor === undefined
        ? {}
        : {
            startedAfter: Math.max(
              opts.wslHoldReadAnchor,
              performance.now() - WSL_HOLD_READ_MAX_AGE_MS
            )
          }),
      retryUnverifiable: true
    })
  let heldDistro = wslDistro
  let state = await readState(heldDistro)
  if (state !== 'running' && mappedDistro && opts.cwd) {
    // Held on a saved drive answer: recheck where the drive maps (never opening it), and gate that.
    await reverifyWslMappedDrive(opts.cwd)
    const remapped = wslMappedDriveDistroForPath(opts.cwd)
    if (!remapped) {
      return
    }
    if (remapped !== heldDistro) {
      heldDistro = remapped
      state = await readState(heldDistro)
    }
  }
  if (state !== 'running') {
    throw new Error(wslDistroHoldMessage(heldDistro, state))
  }
}
