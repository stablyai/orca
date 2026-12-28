import type { WorktreeMeta } from '../../../../../../shared/worktree/meta-types'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { worktreeRowMatchesMetaHost } from '../listing/worktree-meta-host-match'
import { branchName } from '@/lib/source-control/branches/branch-name'
import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import { normalizeWorkspaceAttachmentUpdate } from '../../../../../../shared/workspace-attachments/workspace-attachments'
import type { WorktreeMetaBatchUpdate } from './worktree-meta-update-options'

type RequiredKey<T> = { [K in keyof T]-?: undefined extends T[K] ? never : K }[keyof T]

// Spread keys with undefined intentionally erase optional metadata; protect required Worktree fields from optimistic erasure.
const ERASURE_PROTECTED_KEYS: Record<Extract<RequiredKey<Worktree>, keyof WorktreeMeta>, true> = {
  displayName: true,
  comment: true,
  linkedIssue: true,
  linkedPR: true,
  linkedLinearIssue: true,
  isArchived: true,
  isUnread: true,
  isPinned: true,
  sortOrder: true,
  lastActivityAt: true
}

export function withoutErasedRequiredWorktreeFields(
  updates: Partial<WorktreeMeta>
): Partial<WorktreeMeta> {
  const erased = Object.keys(ERASURE_PROTECTED_KEYS).filter(
    (key) => updates[key as keyof WorktreeMeta] === undefined && Object.hasOwn(updates, key)
  )
  if (erased.length === 0) {
    return updates
  }

  const next = { ...updates }
  for (const key of erased) {
    delete next[key as keyof WorktreeMeta]
  }
  return next
}

/** Applies normalized worktree metadata onto a row, preserving `worktree` identity when unchanged. */
export function applyWorktreeMetaToRow<
  T extends Pick<Worktree, 'branch' | 'displayName' | 'displayNameMode'> &
    Partial<WorktreeMeta> &
    Record<string, unknown>
>(worktree: T, updates: Partial<WorktreeMeta>): T {
  const { displayNameIsPinned, ...metaFields } = normalizeWorkspaceAttachmentUpdate(
    worktree,
    updates
  )
  const next: T = { ...worktree, ...metaFields }
  if (
    metaFields.workspaceStatus !== undefined &&
    metaFields.workspaceStatus !== worktree.workspaceStatus &&
    metaFields.workspaceStatusRevision === undefined
  ) {
    next.workspaceStatusRevision = (worktree.workspaceStatusRevision ?? 0) + 1
  }
  if (displayNameIsPinned !== undefined) {
    next.displayNameMode = displayNameIsPinned ? 'fixed' : 'automatic'
    if (displayNameIsPinned === false && !updates.displayName?.trim()) {
      const automaticName = branchName(next.branch)
      // A detached worktree has no branch-derived label; keep the old text until the host
      // projection supplies its repo/path fallback instead of flashing an empty sidebar row.
      next.displayName = automaticName || worktree.displayName
    }
  }
  if (
    !Object.is(worktree.displayNameMode, next.displayNameMode) ||
    !Object.is(worktree.displayName, next.displayName)
  ) {
    return next
  }
  for (const key of Object.keys(metaFields)) {
    if (!Object.hasOwn(worktree, key) || !Object.is(worktree[key], next[key])) {
      return next
    }
  }
  return worktree
}

/** Applies every update aimed at a row, in order; a drop can re-rank thousands, so rows look theirs up. */
export function worktreeRowUpdater(
  batch: readonly WorktreeMetaBatchUpdate[]
): <T extends Worktree>(worktrees: readonly T[]) => T[] | null {
  const updatesById = new Map<string, WorktreeMetaBatchUpdate[]>()
  for (const entry of batch) {
    const cleaned = { ...entry, updates: withoutErasedRequiredWorktreeFields(entry.updates) }
    const sameId = updatesById.get(entry.worktreeId)
    if (sameId) {
      sameId.push(cleaned)
    } else {
      updatesById.set(entry.worktreeId, [cleaned])
    }
  }
  return (worktrees) => {
    let changed = false
    const next = worktrees.map((worktree) => {
      let row = worktree
      for (const { updates, executionHostId } of updatesById.get(worktree.id) ?? []) {
        if (worktreeRowMatchesMetaHost(row, executionHostId)) {
          row = applyWorktreeMetaToRow(row, updates)
        }
      }
      changed ||= row !== worktree
      return row
    })
    return changed ? next : null
  }
}

export function applyWorktreeUpdateBatch(
  worktreesByRepo: Record<string, Worktree[]>,
  batch: readonly WorktreeMetaBatchUpdate[]
): Record<string, Worktree[]> {
  const updateRows = worktreeRowUpdater(batch)
  const replacements: [string, Worktree[]][] = []
  for (const repoId of new Set(batch.map((entry) => getRepoIdFromWorktreeId(entry.worktreeId)))) {
    const next = worktreesByRepo[repoId] && updateRows(worktreesByRepo[repoId])
    if (next) {
      replacements.push([repoId, next])
    }
  }
  return replacements.length > 0
    ? replaceRecordEntries(worktreesByRepo, replacements)
    : worktreesByRepo
}

export function applyWorktreeUpdates(
  worktreesByRepo: Record<string, Worktree[]>,
  worktreeId: string,
  updates: Partial<WorktreeMeta>,
  executionHostId?: ExecutionHostId
): Record<string, Worktree[]> {
  return applyWorktreeUpdateBatch(worktreesByRepo, [{ worktreeId, updates, executionHostId }])
}
