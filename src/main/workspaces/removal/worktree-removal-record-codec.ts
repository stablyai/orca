import { isWorktreeTrashPath } from './worktree-trash'

export const WORKTREE_REMOVAL_RECORDS_VERSION = 1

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

export type WorktreeRemovalJournalOperation =
  | { op: 'upsert'; record: WorktreeRemovalRecord }
  | { op: 'delete'; worktreeId: string }

export type PersistedWorktreeRemovalRecords = {
  version: number
  journalId?: string
  removals: WorktreeRemovalRecord[]
}

export function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseJournalId(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function parseFailure(value: unknown): WorktreeRemovalFailure | null | undefined {
  if (value === undefined) {
    return undefined
  }
  return isRecordValue(value) &&
    typeof value.message === 'string' &&
    typeof value.failedAt === 'number'
    ? { message: value.message, failedAt: value.failedAt }
    : null
}

export function parseWorktreeRemovalRecord(value: unknown): WorktreeRemovalRecord | null {
  const failure = isRecordValue(value) ? parseFailure(value.failure) : null
  if (
    failure === null ||
    !isRecordValue(value) ||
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
  return {
    worktreeId: value.worktreeId,
    repoId: value.repoId,
    repoPath: value.repoPath,
    worktreePath: value.worktreePath,
    ...(typeof value.trashPath === 'string' ? { trashPath: value.trashPath } : {}),
    branch: value.branch,
    head: value.head,
    deleteBranch: value.deleteBranch,
    force: value.force,
    requestedAt: value.requestedAt,
    ...(typeof value.gitdir === 'string' && value.gitdir ? { gitdir: value.gitdir } : {}),
    ...(failure ? { failure } : {})
  }
}

export type ParsedWorktreeRemovalJournalEntry =
  | { kind: 'op'; operation: WorktreeRemovalJournalOperation }
  | { kind: 'stale' }
  | { kind: 'corrupt' }

export function parseWorktreeRemovalJournalEntry(
  line: string,
  expectedJournalId: string | undefined
): ParsedWorktreeRemovalJournalEntry {
  if (expectedJournalId === undefined) {
    return { kind: 'stale' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(line)
  } catch {
    return { kind: 'corrupt' }
  }
  if (!isRecordValue(parsed) || parsed.version !== WORKTREE_REMOVAL_RECORDS_VERSION) {
    return { kind: 'corrupt' }
  }
  const entryJournalId = parseJournalId(parsed.journalId)
  if (entryJournalId === undefined) {
    return { kind: 'corrupt' }
  }
  if (entryJournalId !== expectedJournalId) {
    return { kind: 'stale' }
  }
  if (parsed.op === 'upsert') {
    const record = parseWorktreeRemovalRecord(parsed.record)
    return record ? { kind: 'op', operation: { op: 'upsert', record } } : { kind: 'corrupt' }
  }
  if (parsed.op === 'delete' && typeof parsed.worktreeId === 'string') {
    return { kind: 'op', operation: { op: 'delete', worktreeId: parsed.worktreeId } }
  }
  return { kind: 'corrupt' }
}

export function encodeWorktreeRemovalJournalOperations(
  operations: readonly WorktreeRemovalJournalOperation[],
  journalId: string
): string {
  return operations
    .map(
      (operation) =>
        `${JSON.stringify({
          version: WORKTREE_REMOVAL_RECORDS_VERSION,
          journalId,
          ...operation
        })}\n`
    )
    .join('')
}

export function countCompleteJournalLines(bytes: Buffer, end: number): number {
  let count = 0
  for (let i = 0; i < end; i += 1) {
    if (bytes[i] === 0x0a) {
      count += 1
    }
  }
  return count
}

export function replayWorktreeRemovalJournalBytes(
  records: Map<string, WorktreeRemovalRecord>,
  bytes: Buffer,
  expectedJournalId: string
): WorktreeRemovalRecord[] {
  const lastNewline = bytes.lastIndexOf(0x0a)
  if (lastNewline === -1) {
    return [...records.values()]
  }
  let corrupt = false
  const complete = bytes.subarray(0, lastNewline).toString('utf-8')
  for (const line of complete.split('\n')) {
    if (!line) {
      continue
    }
    const entry = parseWorktreeRemovalJournalEntry(line, expectedJournalId)
    if (entry.kind === 'corrupt') {
      corrupt = true
      continue
    }
    if (entry.kind === 'stale') {
      continue
    }
    if (entry.operation.op === 'upsert') {
      records.set(entry.operation.record.worktreeId, entry.operation.record)
    } else {
      records.delete(entry.operation.worktreeId)
    }
  }
  const result = [...records.values()]
  return corrupt ? result.filter((record) => record.failure !== undefined) : result
}
