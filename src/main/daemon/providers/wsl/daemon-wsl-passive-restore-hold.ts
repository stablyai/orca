import { readWslDistroRunningState } from '../../../wsl/discovery/wsl-background-distro-gate'
import { wslDistroHoldMessage } from '../../../../shared/remote-runtime/wsl-hosts/wsl-distro-stopped-hold'
import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'
import {
  isWslMappedDriveHeld,
  wslMappedDriveDistroForPath
} from '../../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { confirmWslMappedDriveLetterFromGate } from '../../../wsl/filesystem/wsl-mapped-drive-gate-checks'
import { reverifyWslMappedDrive } from '../../../wsl/filesystem/wsl-mapped-drive-verification'
import { askWindowsBeforeDriveRestore } from '../../../wsl/filesystem/wsl-mapped-drive-wsl-letter-recheck'
import { parsePtySessionId } from '../../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import {
  resolveWslDefaultDistro,
  UNRESOLVED_WSL_DEFAULT
} from '../../../wsl/discovery/wsl-default-distro'

/** A probe started this close before a hold still counts as that spawn's own read. */
const WSL_HOLD_READ_ANCHOR_SLACK_MS = 1
/** Even this spawn's own read goes stale: a daemon respawn or a session lock can sit between holds. */
export const WSL_HOLD_READ_MAX_AGE_MS = 2_000

/** The anchor a spawn's first hold reads after; later holds of the same spawn reuse that read. */
export function wslHoldReadAnchor(): number {
  return performance.now() - WSL_HOLD_READ_ANCHOR_SLACK_MS
}

/** Its cwd, then its session's worktree: the two places a \\wsl.localhost restore takes its distro from. */
function restorePaths(opts: Pick<PtySpawnOptions, 'cwd' | 'sessionId'>): string[] {
  const worktreeId = opts.sessionId ? parsePtySessionId(opts.sessionId).worktreeId : null
  const worktreePath = worktreeId ? splitWorktreeIdForFilesystem(worktreeId)?.worktreePath : null
  return [opts.cwd, worktreePath].filter((path) => typeof path === 'string')
}

/** The path a restore's mapped-drive hold reads the saved answer for. */
export function wslMappedDriveRestorePath(
  opts: Pick<PtySpawnOptions, 'cwd' | 'sessionId'>
): string | null {
  return restorePaths(opts).find((path) => wslMappedDriveDistroForPath(path) !== null) ?? null
}

type WslStartHoldFacts = Pick<
  PtySpawnOptions,
  'wslPassiveRestore' | 'wslBackgroundStart' | 'sessionId' | 'isNewSession' | 'attachOnly'
>

function isUnaskedWslStart(opts: WslStartHoldFacts): boolean {
  const passiveRestore =
    opts.wslPassiveRestore === true && Boolean(opts.sessionId) && opts.isNewSession !== true
  // Background work holds fresh starts too: a new session's `wsl.exe` starts the distro as well.
  return opts.attachOnly !== true && (passiveRestore || opts.wslBackgroundStart === true)
}

/**
 * The distro an unasked start of a WSL shell naming none lands in: `wsl.exe`'s default. Fails
 * closed when WSL can't say which that is, since the start would boot whichever it is.
 */
export async function unnamedWslShellHoldDistro(
  hold: WslStartHoldFacts | undefined
): Promise<string | undefined> {
  if (!hold || !isUnaskedWslStart(hold)) {
    return undefined
  }
  const distro = await resolveWslDefaultDistro()
  if (distro === UNRESOLVED_WSL_DEFAULT) {
    throw new Error(wslDistroHoldMessage('default', 'unverifiable'))
  }
  return distro ?? undefined
}

/**
 * Launch restore, a reload, a remount or main's background start (orchestration, automations,
 * recovery) the user did not ask for would start a stopped distro's `wsl.exe`. It starts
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
  if (!isUnaskedWslStart(opts)) {
    return
  }
  if (!sessionDistro) {
    await Promise.all(restorePaths(opts).map((path) => askWindowsBeforeDriveRestore(path)))
  }
  // A Windows shell in a drive mapped to a distro share boots that distro just by starting there.
  const mappedPath = sessionDistro ? null : wslMappedDriveRestorePath(opts)
  const mappedDistro = mappedPath ? wslMappedDriveDistroForPath(mappedPath) : null
  const wslDistro = sessionDistro ?? mappedDistro ?? undefined
  if (!wslDistro) {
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
  if (mappedPath && isWslMappedDriveHeld(mappedPath)) {
    await confirmWslMappedDriveLetterFromGate(mappedPath)
  }
  let heldDistro = (mappedPath && wslMappedDriveDistroForPath(mappedPath)) ?? wslDistro
  let state = await readState(heldDistro)
  if (state !== 'running' && mappedPath) {
    // Held on a saved drive answer: recheck where the drive maps (never opening it), and gate that.
    await reverifyWslMappedDrive(mappedPath)
    const remapped = wslMappedDriveDistroForPath(mappedPath)
    if (!remapped) {
      return
    }
    if (remapped !== heldDistro) {
      heldDistro = remapped
      state = await readState(heldDistro)
    }
  }
  if (state === 'running' && mappedPath && isWslMappedDriveHeld(mappedPath)) {
    state = 'unverifiable'
  }
  if (state !== 'running') {
    throw new Error(wslDistroHoldMessage(heldDistro, state))
  }
}

/** Holds an unasked start of a stopped distro at the spawn's start, before any provider or cwd probe; the provider's hold reuses this read. */
export async function holdSpawnStartOfStoppedWslDistro(
  hold:
    | Omit<Parameters<typeof holdPassiveRestoreOfStoppedWslDistro>[0], 'wslHoldReadAnchor'>
    | undefined,
  sessionDistro: string | undefined
): Promise<number | undefined> {
  if (!hold) {
    return undefined
  }
  const anchor = wslHoldReadAnchor()
  // A drive letter mapped to a distro share is held here too.
  await holdPassiveRestoreOfStoppedWslDistro({ ...hold, wslHoldReadAnchor: anchor }, sessionDistro)
  return sessionDistro || wslMappedDriveRestorePath(hold) ? anchor : undefined
}
