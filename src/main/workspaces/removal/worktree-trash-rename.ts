import { randomUUID } from 'node:crypto'
import { lstatBigInt, rename } from '../../filesystem/asar-transparent-fs'
import { removeHostTree, toHostRemovalPath } from '../../filesystem/host-tree-removal'
import { describeRemovalFailure } from '../../filesystem/host-tree-removal-failure'
import {
  differentCheckoutAtPathError,
  PARTIAL_WORKTREE_REMOVAL_WARNING
} from '#shared/worktree/removal/removal'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { errorMessage } from '#shared/errors/error-message'
import { startSpan } from '../../observability/tracer'
import { getErrorCode } from '../../git/worktrees/worktree-operation-options'
import { getPathOps } from './worktree-removal-home-guard'
import { readCheckoutMarkerState } from './worktree-removal-gitdir-identity'

export const WORKTREE_TRASH_SIBLING_PREFIX = '.orca-trash-'
export const WORKTREE_TRASH_SIBLING_PATTERN =
  /^\.orca-trash-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const WORKTREE_TRASH_ROLLBACK_MARKER = '-orca-restored-'

export type WorktreeTrashRenameVerification = {
  expectedRoot?: string
  expectedMarker?: string
}

export function isWorktreeTrashPath(targetPath: string): boolean {
  const pathOps = getPathOps(targetPath)
  return WORKTREE_TRASH_SIBLING_PATTERN.test(pathOps.basename(targetPath))
}

export function movedCheckoutMessage(message: string): string {
  return message.startsWith(PARTIAL_WORKTREE_REMOVAL_WARNING)
    ? message
    : `${PARTIAL_WORKTREE_REMOVAL_WARNING} ${message}`
}

export function movedCheckoutError(error: unknown): Error {
  const message = movedCheckoutMessage(errorMessage(error))
  if (error instanceof Error && message === error.message) {
    return error
  }
  return Object.assign(new Error(message, { cause: error }), {
    code: getErrorCode(error)
  })
}

export async function removeWorktreeTrashPath(
  trashPath: string,
  signal?: AbortSignal
): Promise<void> {
  if (!isWorktreeTrashPath(trashPath)) {
    throw new Error(`Refusing to delete non-trash worktree path: ${trashPath}`)
  }
  try {
    await removeHostTree(trashPath, { signal, identifyBlockingProcesses: true })
  } catch (error) {
    throw signal?.aborted ? error : movedCheckoutError(error)
  }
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
  if (verify && !(await verifyCheckoutIdentity(worktreePath, worktreePath, verify))) {
    return null
  }
  const trashPath = createWorktreeTrashSiblingPath(worktreePath)
  const hostTrash = toHostRemovalPath(trashPath)
  try {
    await rename(hostSource, hostTrash)
  } catch (error) {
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
      const restoreError = await rename(hostTrash, hostSource).then(() => null, errnoCodeOrUnknown)
      if (restoreError !== null) {
        const pathOps = getPathOps(worktreePath)
        const normalized = pathOps.resolve(worktreePath)
        const rescuedSuffix = `${WORKTREE_TRASH_ROLLBACK_MARKER}${randomUUID()}`
        const rescuedPath = pathOps.join(
          pathOps.dirname(normalized),
          `${pathOps.basename(normalized)}${rescuedSuffix}`
        )
        const rescued = await rename(hostTrash, toHostRemovalPath(rescuedPath)).then(
          () => true,
          () => false
        )
        // Without the folder's own name, which is the person's.
        startSpan('worktree.trash.restore', {
          attributes: { keptAs: rescued ? rescuedSuffix : pathOps.basename(trashPath) }
        }).fail(restoreError)
      }
      throw error
    }
  }
  return trashPath
}
