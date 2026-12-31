// The sidecar persists before deletion without waiting for batched profile writes or entering profile exports.
import { readFile } from 'node:fs/promises'
import type { PreservedWorktreeBranch } from '#shared/worktree/create-types'
import { isBranchNameValid } from '#shared/git/branch-switch-target'
import { isFullGitObjectId } from '../../git/refs/resolution/commit-object-ref'
import { renameDurable } from '../../filesystem/durable-file-write'
import {
  sidecarSnapshotFile,
  withSidecarSnapshotQueue,
  writeSidecarSnapshot
} from '../../filesystem/sidecar-snapshot-file'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { isWorktreeTrashPath } from './worktree-trash-rename'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { isPlainRecord } from '#shared/validation/plain-record'

const RECORDS_FILE_NAME = 'orca-worktree-removals.json'
const RECORDS_VERSION = 1
// Older workers would discard the root check and resume deletion at a reused path.
const PROTECTED_RECORDS_VERSION = 2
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
  preservedBranch?: PreservedWorktreeBranch
  deleteBranch: boolean
  force: boolean
  /** A phone's delete: its force never discards changes in a multi-repo workspace's other repositories. */
  keepCompanionChanges?: boolean
  requestedAt: number
  /** Cleanup failed; files, Git ownership or metadata may still need an explicit retry. */
  failure?: WorktreeRemovalFailure
}

export type WorktreeRemovalFailure = {
  message: string
  failedAt: number
  finderIdentityRefused?: true
}

type PersistedWorktreeRemovalRecords = {
  version: number
  removals: WorktreeRemovalRecord[]
  /** Projects removed in Orca whose terminals are not yet seen ended; older versions ignore it. */
  removedProjectIds?: string[]
}

type WorktreeRemovalJournal = Pick<PersistedWorktreeRemovalRecords, 'removals'> & {
  removedProjectIds: string[]
}

function parseFailure(value: unknown): WorktreeRemovalFailure | null | undefined {
  if (value === undefined) {
    return undefined
  }
  return isPlainRecord(value) &&
    typeof value.message === 'string' &&
    typeof value.failedAt === 'number'
    ? {
        message: value.message,
        failedAt: value.failedAt,
        ...(value.finderIdentityRefused === true ? { finderIdentityRefused: true } : {})
      }
    : null
}

function parseDetachedBranch(value: unknown): PreservedWorktreeBranch | undefined {
  if (
    isPlainRecord(value) &&
    value.reason === 'detached-commits' &&
    typeof value.branchName === 'string' &&
    value.branchName.startsWith('detached-') &&
    isBranchNameValid(value.branchName) &&
    typeof value.head === 'string' &&
    isFullGitObjectId(value.head)
  ) {
    return { branchName: value.branchName, head: value.head, reason: 'detached-commits' }
  }
  return undefined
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
  const preservedBranch = !value.branch && parseDetachedBranch(value.preservedBranch)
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
    ...(value.keepCompanionChanges === true ? { keepCompanionChanges: true } : {}),
    ...(typeof value.gitdir === 'string' && value.gitdir ? { gitdir: value.gitdir } : {}),
    ...(typeof value.checkoutRootId === 'string' && value.checkoutRootId
      ? { checkoutRootId: value.checkoutRootId }
      : {}),
    ...(preservedBranch ? { preservedBranch } : {}),
    ...(failure ? { failure } : {})
  }
}

export function worktreeRemovalRecordsFile(directory: string): string {
  return sidecarSnapshotFile(directory, RECORDS_FILE_NAME)
}

export async function readWorktreeRemovalRecords(
  directory: string
): Promise<WorktreeRemovalRecord[]> {
  return (await readWorktreeRemovalJournal(directory)).removals
}

export async function readWorktreeRemovalJournal(
  directory: string
): Promise<WorktreeRemovalJournal> {
  const file = worktreeRemovalRecordsFile(directory)
  unreadableJournals.delete(file)
  try {
    const parsed: unknown = JSON.parse(await readFile(file, 'utf-8'))
    if (
      !isPlainRecord(parsed) ||
      (parsed.version !== RECORDS_VERSION && parsed.version !== PROTECTED_RECORDS_VERSION) ||
      !Array.isArray(parsed.removals)
    ) {
      throw new Error('Unsupported worktree removal journal format')
    }
    const { removedProjectIds } = parsed
    return {
      removals: parsed.removals.flatMap((entry) => parseRecord(entry) ?? []),
      removedProjectIds: Array.isArray(removedProjectIds)
        ? removedProjectIds.filter((id): id is string => typeof id === 'string' && id !== '')
        : []
    }
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      unreadableJournals.add(file)
      console.warn(`[worktrees] could not read removal journal ${file}`, error)
    }
    return { removals: [], removedProjectIds: [] }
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
  committed?: () => void,
  currentRemovedProjectIds: () => string[] = () => []
): Promise<void> {
  const file = worktreeRemovalRecordsFile(directory)
  return withSidecarSnapshotQueue(file, async () => {
    const removals = current()
    if (removals === null) {
      return
    }
    const removedProjectIds = currentRemovedProjectIds()
    const version = removals.some((record) => record.checkoutRootId)
      ? PROTECTED_RECORDS_VERSION
      : RECORDS_VERSION
    await writeSidecarSnapshot(
      file,
      {
        version,
        removals,
        ...(removedProjectIds.length > 0 ? { removedProjectIds } : {})
      } satisfies PersistedWorktreeRemovalRecords,
      () => moveUnreadableJournalAside(file)
    )
    committed?.()
  })
}
