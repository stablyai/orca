import { randomUUID } from 'node:crypto'
import { lstatBigInt, rename } from '../../filesystem/asar-transparent-fs'
import { removeHostTree, toHostRemovalPath } from '../../filesystem/host-tree-removal'
import { describeRemovalFailure } from '../../filesystem/host-tree-removal-failure'
import { differentCheckoutAtPathError } from '../../../shared/worktree/removal/removal'
import { getErrorCode } from '../../git/worktrees/worktree-operation-options'
import { getPathOps } from './worktree-removal-home-guard'
import { readCheckoutMarkerState } from './worktree-removal-gitdir-identity'

export const WORKTREE_TRASH_SIBLING_PREFIX = '.orca-trash-'
export const WORKTREE_TRASH_SIBLING_PATTERN =
  /^\.orca-trash-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const WORKTREE_TRASH_ROLLBACK_MARKER = '-orca-restored-'

// Process-lifetime safety net if both rollback and non-trash rescue renames fail.
export const protectedRollbackPaths = new Set<string>()

export type WorktreeTrashRenameVerification = {
  expectedRoot?: string
  expectedMarker?: string
  /** Persist ownership before the `.orca-trash-*` name can exist. */
  onBeforeRename?: (trashPath: string) => Promise<void>
  /** Remove the durable pre-claim when rename did not create the sibling. */
  onRenameFailed?: (trashPath: string) => Promise<void>
}

export function isWorktreeTrashPath(targetPath: string): boolean {
  const pathOps = getPathOps(targetPath)
  return WORKTREE_TRASH_SIBLING_PATTERN.test(pathOps.basename(targetPath))
}

export async function removeWorktreeTrashPath(
  trashPath: string,
  signal?: AbortSignal
): Promise<void> {
  if (!isWorktreeTrashPath(trashPath)) {
    throw new Error(`Refusing to delete non-trash worktree path: ${trashPath}`)
  }
  await removeHostTree(trashPath, { signal })
}

export function createWorktreeTrashSiblingPath(worktreePath: string): string {
  const pathOps = getPathOps(worktreePath)
  const normalized = pathOps.resolve(worktreePath)
  const parent = pathOps.dirname(normalized)
  if (!parent || parent === normalized) {
    throw new Error(`Refusing to delete protected worktree path: ${worktreePath}`)
  }
  return pathOps.join(parent, `${WORKTREE_TRASH_SIBLING_PREFIX}${randomUUID()}`)
}

async function verifyCheckoutIdentity(
  targetPath: string,
  originalPath: string,
  verify: WorktreeTrashRenameVerification
): Promise<boolean> {
  let stats
  try {
    stats = await lstatBigInt(toHostRemovalPath(targetPath))
  } catch (error) {
    const code = getErrorCode(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return false
    }
    throw describeRemovalFailure(error)
  }
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw differentCheckoutAtPathError(originalPath)
  }
  if (
    verify.expectedRoot !== undefined &&
    stats.dev !== undefined &&
    stats.ino !== undefined &&
    `${stats.dev}:${stats.ino}` !== verify.expectedRoot
  ) {
    throw differentCheckoutAtPathError(originalPath)
  }
  if (verify.expectedMarker !== undefined) {
    const marker = await readCheckoutMarkerState(targetPath)
    if (marker.kind !== 'file' || marker.identity !== verify.expectedMarker) {
      throw differentCheckoutAtPathError(originalPath)
    }
  }
  return true
}

/** Atomically move a real directory to a unique sibling on the same volume; fail safe if rename fails. */
export async function renameDirectoryToWorktreeTrash(
  worktreePath: string,
  verify?: WorktreeTrashRenameVerification
): Promise<string | null> {
  const hostSource = toHostRemovalPath(worktreePath)
  let stats
  try {
    stats = await lstatBigInt(hostSource)
  } catch (error) {
    const code = getErrorCode(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return null
    }
    throw describeRemovalFailure(error)
  }
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new Error(`Refusing to delete unregistered worktree path: ${worktreePath}`)
  }
  if (isWorktreeTrashPath(worktreePath)) {
    return worktreePath
  }
  if (verify && !(await verifyCheckoutIdentity(worktreePath, worktreePath, verify))) {
    return null
  }
  const trashPath = createWorktreeTrashSiblingPath(worktreePath)
  const hostTrash = toHostRemovalPath(trashPath)
  await verify?.onBeforeRename?.(trashPath)
  try {
    await rename(hostSource, hostTrash)
  } catch (error) {
    await verify?.onRenameFailed?.(trashPath)
    if (getErrorCode(error) === 'ENOENT') {
      return null
    }
    throw describeRemovalFailure(error)
  }
  if (verify) {
    try {
      if (!(await verifyCheckoutIdentity(trashPath, worktreePath, verify))) {
        return null
      }
    } catch (error) {
      // A replacement slipped in right before rename; move it back or out of `.orca-trash-*` so sweep can never delete it.
      const restored = await rename(hostTrash, hostSource).then(
        () => true,
        () => false
      )
      if (!restored) {
        const pathOps = getPathOps(worktreePath)
        const normalized = pathOps.resolve(worktreePath)
        const rescuedPath = pathOps.join(
          pathOps.dirname(normalized),
          `${pathOps.basename(normalized)}${WORKTREE_TRASH_ROLLBACK_MARKER}${randomUUID()}`
        )
        const rescued = await rename(hostTrash, toHostRemovalPath(rescuedPath)).then(
          () => true,
          () => false
        )
        if (!rescued) {
          protectedRollbackPaths.add(hostTrash)
        }
      }
      throw error
    }
  }
  return trashPath
}
