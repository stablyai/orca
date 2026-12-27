import {
  CheckoutIdentityRefusal,
  differentCheckoutAtPathError
} from '../../../shared/worktree/removal/removal'
import { removeHostTree } from '../../filesystem/host-tree-removal'
import { parseWslPath } from '../../wsl/filesystem/unc-path-access'
import type { LocalWorktreeFilesystemOptions } from './local-worktree-filesystem'
import {
  getLocalWorktreePathAccess,
  removeLocalWorktreePath,
  toLocalWorktreeRuntimePaths
} from './local-worktree-filesystem'
import {
  proveOrphanedCheckoutGuard,
  readCheckoutMarkerState,
  readCheckoutRootState
} from './worktree-removal-gitdir-identity'
import { provesLocalOrphanedWorktree } from './local-orphaned-worktree-proof'
import {
  isWorktreePathMissing,
  ORPHANED_WORKTREE_DIRECTORY_MESSAGE
} from './worktree-removal-safety'
import { CLIENT_REMOVAL_HOME } from './worktree-removal-home-guard'
import { renameDirectoryToWorktreeTrash } from './worktree-trash-rename'
import { throwIfSignalAborted } from '../../../shared/concurrency/abort-signal-reason'

export async function cleanupLocalOrphanedWorktreeDirectory(
  repoPath: string,
  path: string,
  options: LocalWorktreeFilesystemOptions,
  /** Thrown instead of deleting an existing folder; null when the deletion is forced. */
  leftoverRefusal: Error | null,
  closeWatchers: (path: string) => Promise<void>,
  signal?: AbortSignal,
  markerOptions: { expectedMarker?: string; forbidAnyMarker?: boolean } = {},
  onTrashed?: (trashPath: string) => Promise<void>
): Promise<void> {
  throwIfSignalAborted(signal)
  const access = getLocalWorktreePathAccess(options, path)
  const [runtimePath, runtimeRepoPath] = await toLocalWorktreeRuntimePaths(
    [path, repoPath],
    options,
    signal
  )
  const guard = await proveOrphanedCheckoutGuard(
    path,
    options,
    () =>
      provesLocalOrphanedWorktree(path, repoPath, options, CLIENT_REMOVAL_HOME, [
        runtimePath,
        runtimeRepoPath
      ]),
    markerOptions
  )
  throwIfSignalAborted(signal)
  // Git can't read an orphan's changes, so only a forced deletion may lose them.
  if (guard && leftoverRefusal && !guard.alreadyAbsent) {
    throw leftoverRefusal
  }
  if (guard) {
    await closeWatchers(path)
    throwIfSignalAborted(signal)
    const canRenameToTrash =
      !options.wslDistro &&
      !parseWslPath(path) &&
      !guard.alreadyAbsent &&
      guard.expectedMarker !== undefined
    if (canRenameToTrash) {
      const rootAfter = await readCheckoutRootState(path, options)
      throwIfSignalAborted(signal)
      if (rootAfter.kind !== 'absent') {
        if (
          rootAfter.kind !== 'directory' ||
          (guard.expectedRoot && rootAfter.identity && rootAfter.identity !== guard.expectedRoot)
        ) {
          throw differentCheckoutAtPathError(path)
        }
        const markerAfter = await readCheckoutMarkerState(path, options)
        throwIfSignalAborted(signal)
        if (markerAfter.kind !== 'file' || markerAfter.identity !== guard.expectedMarker) {
          throw differentCheckoutAtPathError(path)
        }
        const trashPath = await renameDirectoryToWorktreeTrash(path, {
          expectedRoot: guard.expectedRoot,
          expectedMarker: guard.expectedMarker
        }).catch((error: unknown) => {
          throwIfSignalAborted(signal)
          if (error instanceof CheckoutIdentityRefusal) {
            throw error
          }
          return null
        })
        if (trashPath) {
          await onTrashed?.(trashPath)
          await removeHostTree(trashPath, { signal, identifyBlockingProcesses: true })
          return
        }
      }
    } else {
      await removeLocalWorktreePath(path, options, signal, guard).catch((error: unknown) => {
        throwIfSignalAborted(signal)
        if (error instanceof CheckoutIdentityRefusal) {
          throw error
        }
      })
    }
  } else {
    console.warn(`[worktrees] Refusing recursive cleanup for unproven worktree directory: ${path}`)
  }
  if (!(await isWorktreePathMissing(runtimePath, access.statPath))) {
    throw new Error(ORPHANED_WORKTREE_DIRECTORY_MESSAGE)
  }
}
