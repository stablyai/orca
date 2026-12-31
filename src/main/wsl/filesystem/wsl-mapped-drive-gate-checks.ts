/**
 * The mapped-drive checks the access gate runs, installed by the Windows startup of whichever
 * process owns the store (main, or a backend or orcad core). Why not imported: the gate sits in
 * chunks worker threads load, and the classifier must stay out of them.
 * A worker has no saved drive answers, so it never needs these checks.
 */
export type WslDriveWake = {
  signal: AbortSignal
  advance?: () => void
  lookup?: Promise<{ distro?: string; at: number } | undefined>
  confirmed?: string
}

export type WslMappedDriveChecks = {
  recheckInBackground: (path: string) => void
  sameShare: (left: string, right: string) => boolean
  pendingConfirmation: (letter: string) => string | null
  confirmWslLetter: (path: string) => Promise<void>
  recheckWslLetterInBackground: (path: string) => void
  reverify: (path: string) => Promise<void>
  refreshForUserAct: (path: string, wake?: WslDriveWake) => Promise<void>
}

let installed: WslMappedDriveChecks | null = null

export function installWslMappedDriveChecks(checks: WslMappedDriveChecks): void {
  installed = checks
}

/** Rechecks a drive letter's mapping in the background; never reads the drive. */
export function recheckWslMappedDriveFromGate(path: string): void {
  installed?.recheckInBackground(path)
}

export function sameWslMappedDriveShare(left: string | null, right: string | null): boolean {
  return left === right || Boolean(left && right && installed?.sameShare(left, right))
}

export function wslMappedDrivePendingConfirmation(letter: string): string | null {
  return installed?.pendingConfirmation(letter) ?? null
}

/** Before allowing a read on a drive saved in WSL: re-reads its mapping when due; never reads the drive. */
export async function confirmWslMappedDriveLetterFromGate(path: string): Promise<void> {
  await installed?.confirmWslLetter(path)
}

/** A synchronous reader of a drive saved in WSL: the same check, in the background. */
export function recheckWslMappedDriveLetterFromGate(path: string): void {
  installed?.recheckWslLetterInBackground(path)
}

/** Re-reads where `path`'s drive maps when its answer is old; never reads the drive. */
export async function reverifyWslMappedDriveFromGate(path: string): Promise<void> {
  await installed?.reverify(path)
}

/** A user act on `path`: re-reads its drive's mapping first, so Start wakes the right distro. */
export async function refreshWslMappedDriveFromGate(
  path: string,
  wake?: WslDriveWake
): Promise<void> {
  await installed?.refreshForUserAct(path, wake)
}
