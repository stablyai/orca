/** While a move record can't be read, a drive Windows won't name may be a moved project's: callers of these checks leave it closed. */
import { WorktreeCatalogUnavailableError } from '../../../../shared/worktree/catalog/worktree-catalog-availability'
import { reverifyWslMappedDriveFromGate } from '../../../wsl/filesystem/wsl-mapped-drive-gate-checks'
import {
  wslMappedDriveLastKnownShare,
  wslMappedDriveLetterForCheck
} from '../../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import {
  isLocalWslMoveRow,
  isWslMoveFenceLoaded,
  isWslMoveFenceReadable
} from './wsl-move-scope-guard'

type RepoRow = { path: string; connectionId?: string | null; executionHostId?: string | null }

/** A distro path, or a drive known to map into one, is false here: the access gate covers those. */
export function mayBeUnreadWslMoveDrive(path: string): boolean {
  if (process.platform !== 'win32' || !isWslMoveFenceLoaded() || isWslMoveFenceReadable()) {
    return false
  }
  const letter = wslMappedDriveLetterForCheck(path)
  const known = letter ? wslMappedDriveLastKnownShare(letter) : null
  return letter !== null && (!known || known.lookup === 'failed')
}

/** Asks Windows about the drive again first, without opening it, so an ordinary project is let through. */
export async function isUnreadWslMoveScanHeld(repo: RepoRow): Promise<boolean> {
  if (!isLocalWslMoveRow(repo) || !mayBeUnreadWslMoveDrive(repo.path)) {
    return false
  }
  await reverifyWslMappedDriveFromGate(repo.path)
  return mayBeUnreadWslMoveDrive(repo.path)
}

export async function assertUnreadWslMoveScanAllowed(repo: RepoRow): Promise<void> {
  if (await isUnreadWslMoveScanHeld(repo)) {
    throw new WorktreeCatalogUnavailableError(
      `Git did not scan ${repo.path}: a WSL move record can't be read, and Windows can't say whether this drive is in WSL.`
    )
  }
}
