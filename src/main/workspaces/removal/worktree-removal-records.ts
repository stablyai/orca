// The sidecar persists before deletion without waiting for batched profile writes or entering profile exports.
import { readFile } from 'node:fs/promises'
import { renameDurable } from '../../filesystem/durable-file-write'
import {
  sidecarSnapshotFile,
  withSidecarSnapshotQueue,
  writeSidecarSnapshot
} from '../../filesystem/sidecar-snapshot-file'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { isWorktreeTrashPath } from './worktree-trash-rename'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { isPlainRecord } from '../../../shared/validation/plain-record'

const RECORDS_FILE_NAME = 'orca-worktree-removals.json'
const RECORDS_VERSION = 1
// An unreadable journal may hold accepted removals, so the next write moves it aside instead of replacing it.
const unreadableJournals = new Set<string>()

/** Accepted choices needed to resume this host's removal after a restart. */
export type WorktreeRemovalRecord = {
  worktreeId: string
  repoId: string
  repoPath: string
  worktreePath: string
  /** Unique sibling `.orca-trash-<uuid>` path already moved aside; retries delete only this path. */
  trashPath?: string
  /** Short branch name the checkout had; empty when detached. */
  branch: string
  /** Branch head when the removal was accepted; empty when unknown. */
  head: string
  /** Admin entry the checkout's `.git` file named when accepted; a leftover naming another is not this checkout. */
  gitdir?: string
  /** The directory that held the accepted marker, for macOS Finder cleanup after Git unregisters it. */
  checkoutRootId?: string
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

function parseFailure(value: unknown): WorktreeRemovalFailure | null | undefined {
  if (value === undefined) {
    return undefined
  }
  return isPlainRecord(value) &&
    typeof value.message === 'string' &&
    typeof value.failedAt === 'number'
    ? { message: value.message, failedAt: value.failedAt }
    : null
}

function parseRecord(value: unknown): WorktreeRemovalRecord | null {
  const failure = isPlainRecord(value) ? parseFailure(value.failure) : null
  if (
    failure === null ||
    !isPlainRecord(value) ||
    typeof value.worktreeId !== 'string' ||
    typeof value.repoId !== 'string' ||
    typeof value.repoPath !== 'string' ||
    typeof value.worktreePath !== 'string' ||
    (value.trashPath !== undefined &&
      (typeof value.trashPath !== 'string' || !isWorktreeTrashPath(value.trashPath))) ||
    typeof value.branch !== 'string' ||
    typeof value.head !== 'string' ||
    typeof value.deleteBranch !== 'boolean' ||
    typeof value.force !== 'boolean' ||
    typeof value.requestedAt !== 'number'
  ) {
    return null
  }
  const { worktreePath, trashPath } = value
  return {
    worktreeId: value.worktreeId,
    repoId: value.repoId,
    repoPath: value.repoPath,
    worktreePath,
    // Older builds recorded a checkout as its own trash. Recheck its identity on resume.
    ...(trashPath && !areWorktreePathsEqual(worktreePath, trashPath) ? { trashPath } : {}),
    branch: value.branch,
    head: value.head,
    deleteBranch: value.deleteBranch,
    force: value.force,
    requestedAt: value.requestedAt,
    ...(typeof value.gitdir === 'string' && value.gitdir ? { gitdir: value.gitdir } : {}),
    ...(typeof value.checkoutRootId === 'string' && value.checkoutRootId
      ? { checkoutRootId: value.checkoutRootId }
      : {}),
    ...(failure ? { failure } : {})
  }
}

export function worktreeRemovalRecordsFile(directory: string): string {
  return sidecarSnapshotFile(directory, RECORDS_FILE_NAME)
}

export async function readWorktreeRemovalRecords(
  directory: string
): Promise<WorktreeRemovalRecord[]> {
  const file = worktreeRemovalRecordsFile(directory)
  unreadableJournals.delete(file)
  try {
    const parsed: unknown = JSON.parse(await readFile(file, 'utf-8'))
    if (
      !isPlainRecord(parsed) ||
      parsed.version !== RECORDS_VERSION ||
      !Array.isArray(parsed.removals)
    ) {
      throw new Error('Unsupported worktree removal journal format')
    }
    return parsed.removals.flatMap((entry) => parseRecord(entry) ?? [])
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      unreadableJournals.add(file)
      console.warn(`[worktrees] could not read removal journal ${file}`, error)
    }
    return []
  }
}

async function moveUnreadableJournalAside(file: string): Promise<void> {
  if (!unreadableJournals.has(file)) {
    return
  }
  try {
    await renameDurable(file, `${file}.corrupt-${Date.now()}`)
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  }
  unreadableJournals.delete(file)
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
    await writeSidecarSnapshot(
      file,
      { version: RECORDS_VERSION, removals } satisfies PersistedWorktreeRemovalRecords,
      () => moveUnreadableJournalAside(file)
    )
    committed?.()
  })
}
