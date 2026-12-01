// The sidecar persists before deletion without waiting for batched profile writes or entering profile exports.
import {
  readSidecarSnapshot,
  sidecarSnapshotFile,
  withSidecarSnapshotQueue,
  writeSidecarSnapshot
} from '../../filesystem/sidecar-snapshot-file'
import { isWorktreeTrashPath } from './worktree-trash'

const RECORDS_FILE_NAME = 'orca-worktree-removals.json'
const RECORDS_VERSION = 1

/** Checkout identity captured before rename; recovery must re-verify it on `trashPath` before deleting. */
export type WorktreeTrashIdentity = {
  expectedRoot?: string
  expectedMarker?: string
}

/** Accepted choices needed to resume this host's removal after a restart. */
export type WorktreeRemovalRecord = {
  worktreeId: string
  repoId: string
  repoPath: string
  worktreePath: string
  /** Unique sibling `.orca-trash-<uuid>` path claimed before rename; recovery deletes only after verifying `trashIdentity`. */
  trashPath?: string
  /** Checkout identity captured before rename; recovery must re-verify it on `trashPath` before deleting. */
  trashIdentity?: WorktreeTrashIdentity
  /** Durable protection: rollback/rescue or recovery verification failed; never auto-delete `trashPath`. */
  trashProtected?: boolean
  /** Short branch name the checkout had; empty when detached. */
  branch: string
  /** Branch head when the removal was accepted; empty when unknown. */
  head: string
  /** Admin entry the checkout's `.git` file named when accepted; a leftover naming another is not this checkout. */
  gitdir?: string
  deleteBranch: boolean
  force: boolean
  requestedAt: number
  /** Cleanup failed; files, Git ownership or metadata may still need an explicit retry. */
  failure?: WorktreeRemovalFailure
}

export type WorktreeRemovalFailure = {
  message: string
  failedAt: number
}

type PersistedWorktreeRemovalRecords = {
  version: number
  removals: WorktreeRemovalRecord[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseFailure(value: unknown): WorktreeRemovalFailure | null | undefined {
  if (value === undefined) {
    return undefined
  }
  return isRecord(value) && typeof value.message === 'string' && typeof value.failedAt === 'number'
    ? { message: value.message, failedAt: value.failedAt }
    : null
}

function parseTrashIdentity(value: unknown): WorktreeTrashIdentity | null | undefined {
  if (value === undefined) {
    return undefined
  }
  if (!isRecord(value)) {
    return null
  }
  if (
    (value.expectedRoot !== undefined && typeof value.expectedRoot !== 'string') ||
    (value.expectedMarker !== undefined && typeof value.expectedMarker !== 'string')
  ) {
    return null
  }
  const identity: WorktreeTrashIdentity = {
    ...(typeof value.expectedRoot === 'string' && value.expectedRoot
      ? { expectedRoot: value.expectedRoot }
      : {}),
    ...(typeof value.expectedMarker === 'string' && value.expectedMarker
      ? { expectedMarker: value.expectedMarker }
      : {})
  }
  return identity.expectedRoot || identity.expectedMarker ? identity : undefined
}

function parseRecord(value: unknown): WorktreeRemovalRecord | null {
  const failure = isRecord(value) ? parseFailure(value.failure) : null
  const trashIdentity = isRecord(value) ? parseTrashIdentity(value.trashIdentity) : null
  if (
    failure === null ||
    trashIdentity === null ||
    !isRecord(value) ||
    typeof value.worktreeId !== 'string' ||
    typeof value.repoId !== 'string' ||
    typeof value.repoPath !== 'string' ||
    typeof value.worktreePath !== 'string' ||
    (value.trashPath !== undefined &&
      (typeof value.trashPath !== 'string' || !isWorktreeTrashPath(value.trashPath))) ||
    (value.trashProtected !== undefined && typeof value.trashProtected !== 'boolean') ||
    typeof value.branch !== 'string' ||
    typeof value.head !== 'string' ||
    typeof value.deleteBranch !== 'boolean' ||
    typeof value.force !== 'boolean' ||
    typeof value.requestedAt !== 'number'
  ) {
    return null
  }
  return {
    worktreeId: value.worktreeId,
    repoId: value.repoId,
    repoPath: value.repoPath,
    worktreePath: value.worktreePath,
    ...(typeof value.trashPath === 'string' ? { trashPath: value.trashPath } : {}),
    ...(trashIdentity ? { trashIdentity } : {}),
    ...(value.trashProtected === true ? { trashProtected: true } : {}),
    branch: value.branch,
    head: value.head,
    deleteBranch: value.deleteBranch,
    force: value.force,
    requestedAt: value.requestedAt,
    ...(typeof value.gitdir === 'string' && value.gitdir ? { gitdir: value.gitdir } : {}),
    ...(failure ? { failure } : {})
  }
}

export function worktreeRemovalRecordsFile(directory: string): string {
  return sidecarSnapshotFile(directory, RECORDS_FILE_NAME)
}

export async function readWorktreeRemovalRecords(
  directory: string
): Promise<WorktreeRemovalRecord[]> {
  const parsed = await readSidecarSnapshot(worktreeRemovalRecordsFile(directory))
  if (!isRecord(parsed) || parsed.version !== RECORDS_VERSION || !Array.isArray(parsed.removals)) {
    return []
  }
  return parsed.removals.flatMap((entry) => parseRecord(entry) ?? [])
}

/** Read current records when the queued write runs so newer state wins; returning null skips a redundant write. */
export function writeWorktreeRemovalRecords(
  directory: string,
  current: () => WorktreeRemovalRecord[] | null,
  committed?: () => void
): Promise<void> {
  const file = worktreeRemovalRecordsFile(directory)
  return withSidecarSnapshotQueue(file, async () => {
    const removals = current()
    if (removals === null) {
      return
    }
    await writeSidecarSnapshot(file, {
      version: RECORDS_VERSION,
      removals
    } satisfies PersistedWorktreeRemovalRecords)
    committed?.()
  })
}
