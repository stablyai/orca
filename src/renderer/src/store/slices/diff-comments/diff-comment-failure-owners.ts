import type { AppState } from '../../types'
import type { DiffComment } from '../../../../../shared/file-review/diff-comment-types'
import type { StoreObserverHost } from '../../store-observer-installers'
import { findCopyRows } from './worktree-diff-comments-selector'
import { findOwnedFolder, type DiffCommentOwner } from './diff-comment-owner'
import { readDiffCommentsFromHost } from './diff-comment-host-write'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '../../workspaces/catalog/workspace-record-fields'

// Why: a failed write may still have landed, so until a write succeeds this copy can't name what the host holds.
// The ids are every note this copy listed or tried to write since: only those are its to change on the host.
const ownNoteIdsAfterFailure = new Map<string, { owner: DiffCommentOwner; ids: Set<string> }>()
const lengthOf = (rows: readonly unknown[] | undefined): number => rows?.length ?? 0

function hasOwnedCopy(state: AppState, owner: DiffCommentOwner): boolean {
  if (owner.kind === 'folder') {
    return findOwnedFolder(state, owner) !== null
  }
  return findCopyRows(state, owner.worktreeId, owner.authority).length > 0
}

export function resolveDiffCommentsBaseAfterFailure(args: {
  floorKey: string
  owner: DiffCommentOwner
  floor: DiffComment[]
  requested: DiffComment[]
  normalize: (comment: DiffComment) => DiffComment
}): DiffComment[] | Promise<DiffComment[]> {
  const { floorKey, owner, floor, requested, normalize } = args
  const own = ownNoteIdsAfterFailure.get(floorKey)?.ids
  if (!own) {
    return floor
  }
  return readDiffCommentsFromHost(owner).then((held) => {
    const mine = new Set([...own, ...[...floor, ...requested].map((note) => note.id)])
    return held.filter((note) => mine.has(note.id)).map(normalize)
  })
}

export function clearDiffCommentFailureOwner(floorKey: string): void {
  ownNoteIdsAfterFailure.delete(floorKey)
}

export function recordDiffCommentFailureOwner(args: {
  state: AppState
  floorKey: string
  owner: DiffCommentOwner
  writeAttempted: boolean
  floor: readonly DiffComment[]
  sent: readonly DiffComment[]
}): void {
  const { state, floorKey, owner, writeAttempted, floor, sent } = args
  // Drop entries for copies that have left the store (e.g. host catalog sync without explicit remove).
  sweepDiffCommentFailureOwners(state)
  if (!hasOwnedCopy(state, owner)) {
    ownNoteIdsAfterFailure.delete(floorKey)
    return
  }
  // Why: nothing left this copy (e.g. the recovery read failed), so the host can hold no new note of it; earlier debt stays.
  if (!writeAttempted) {
    return
  }
  const own = ownNoteIdsAfterFailure.get(floorKey)?.ids ?? new Set<string>()
  for (const note of [...floor, ...sent]) {
    own.add(note.id)
  }
  ownNoteIdsAfterFailure.set(floorKey, { owner, ids: own })
}

/** Retires tracking for exactly the copies no longer in the store; a same-id copy on another host keeps its own. */
function sweepDiffCommentFailureOwners(
  state: AppState,
  mayHaveLeft: (owner: DiffCommentOwner) => boolean = () => true
): void {
  for (const [key, entry] of ownNoteIdsAfterFailure) {
    if (mayHaveLeft(entry.owner) && !hasOwnedCopy(state, entry.owner)) {
      ownNoteIdsAfterFailure.delete(key)
    }
  }
}

/** Every path that drops a copy shortens a catalog list or removes a host, so one listener retires its tracking. */
export function installDiffCommentFailureOwnerRetirement(store: StoreObserverHost): void {
  store.subscribe((state, previous) => {
    if (ownNoteIdsAfterFailure.size === 0) {
      return
    }
    // Why lengths: metadata, unread and activity writes replace catalog arrays without removing a row; they cost nothing.
    const hostsLeft =
      lengthOf(state.runtimeEnvironments) < lengthOf(previous.runtimeEnvironments) ||
      state.removedRuntimeEnvironmentIds !== previous.removedRuntimeEnvironmentIds ||
      lengthOf(state.repos) < lengthOf(previous.repos)
    const foldersShrank =
      hostsLeft ||
      lengthOf(selectFolderWorkspaces(state)) < lengthOf(selectFolderWorkspaces(previous)) ||
      lengthOf(state.projectGroups) < lengthOf(previous.projectGroups)
    const rowsByRepo = selectWorktreesByRepo(state)
    const rowsByRepoBefore = selectWorktreesByRepo(previous)
    if (!foldersShrank && rowsByRepo === rowsByRepoBefore) {
      return
    }
    sweepDiffCommentFailureOwners(state, (owner) => {
      if (owner.kind === 'folder') {
        return foldersShrank
      }
      const repoId = getRepoIdFromWorktreeId(owner.worktreeId)
      return hostsLeft || lengthOf(rowsByRepo?.[repoId]) < lengthOf(rowsByRepoBefore?.[repoId])
    })
  })
}

/** Retires failed-write note tracking for removed worktrees and folder workspaces. */
export function forgetDiffCommentFailureOwners(worktreeIds: Iterable<string>): void {
  const removed = worktreeIds instanceof Set ? worktreeIds : new Set(worktreeIds)
  if (removed.size === 0 || ownNoteIdsAfterFailure.size === 0) {
    return
  }
  for (const [key, entry] of ownNoteIdsAfterFailure) {
    if (removed.has(entry.owner.worktreeId)) {
      ownNoteIdsAfterFailure.delete(key)
    }
  }
}
