import type { AppState } from '../../types'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import type { StoreObserverHost } from '../../store-observer-installers'
import { findCopyRows } from './worktree-diff-comments-selector'
import { diffCommentOwnerKey, findOwnedFolder, type DiffCommentOwner } from './diff-comment-owner'
import { readDiffCommentsFromHost } from './diff-comment-host-write'
import { diffCommentSendKey } from '@/store/slices/diff-comments/notes-send-in-flight'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '../../workspaces/catalog/workspace-record-fields'

// Why: a failed write may still have landed, so until a write succeeds this copy can't name what the host holds.
// What the failed writes changed tells their landed result apart from another client's edit or delete.
type FailedWrites = { owner: DiffCommentOwner; versions: Set<string>; removedIds: Set<string> }
const failedWritesByCopy = new Map<string, FailedWrites>()
// Why: a worktree row update need only look at the repos that hold tracked copies.
const trackedKeysByRepo = new Map<string, Set<string>>()

function noteVersion(owner: DiffCommentOwner, note: DiffComment): string {
  // The send key ignores a Markdown note's path, but a rename is a new write.
  return `${diffCommentSendKey(owner, note)}@${note.sentAt ?? ''}@${note.filePath}`
}

function track(key: string, failed: FailedWrites): void {
  const { owner } = failed
  failedWritesByCopy.set(key, failed)
  if (owner.kind === 'worktree') {
    const repoId = getRepoIdFromWorktreeId(owner.worktreeId)
    trackedKeysByRepo.set(repoId, (trackedKeysByRepo.get(repoId) ?? new Set()).add(key))
  }
}

function untrack(key: string): void {
  const owner = failedWritesByCopy.get(key)?.owner
  failedWritesByCopy.delete(key)
  if (owner?.kind === 'worktree') {
    const repoId = getRepoIdFromWorktreeId(owner.worktreeId)
    const keys = trackedKeysByRepo.get(repoId)
    keys?.delete(key)
    if (keys?.size === 0) {
      trackedKeysByRepo.delete(repoId)
    }
  }
}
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
  const failed = failedWritesByCopy.get(floorKey)
  if (!failed) {
    return floor
  }
  return readDiffCommentsFromHost(owner).then((held) => {
    const floorById = new Map(floor.map((note) => [note.id, note]))
    const requestedById = new Map(requested.map((note) => [note.id, note]))
    const heldIds = new Set(held.map((note) => note.id))
    const base = held.map(normalize).flatMap((note) => {
      if (failed.versions.has(noteVersion(owner, note))) {
        return [note]
      }
      // Another client changed it: the floor is what this copy last knew. An unsaved add still listed here has none.
      const known = floorById.get(note.id) ?? (requestedById.has(note.id) ? note : undefined)
      return known ? [known] : []
    })
    // Why: a base without these would add back what another client deleted; a note edited (not just moved) here since still returns.
    const deletedElsewhere = floor.filter((note) => {
      const shown = requestedById.get(note.id)
      return (
        shown !== undefined &&
        !heldIds.has(note.id) &&
        !failed.removedIds.has(note.id) &&
        noteVersion(owner, { ...shown, filePath: note.filePath }) === noteVersion(owner, note)
      )
    })
    return [...base, ...deletedElsewhere]
  })
}

export function hasUnconfirmedDiffCommentWrite(owner: DiffCommentOwner): boolean {
  return failedWritesByCopy.has(diffCommentOwnerKey(owner))
}

export function clearDiffCommentFailureOwner(floorKey: string): void {
  untrack(floorKey)
}

export function recordDiffCommentFailureOwner(args: {
  state: AppState
  floorKey: string
  owner: DiffCommentOwner
  /** The base the failed write went out with; undefined when nothing was sent. */
  sentBase: readonly DiffComment[] | undefined
  sent: readonly DiffComment[]
}): void {
  const { state, floorKey, owner, sentBase, sent } = args
  // Drop entries for copies that have left the store (e.g. host catalog sync without explicit remove).
  sweepDiffCommentFailureOwners(state)
  if (!hasOwnedCopy(state, owner)) {
    untrack(floorKey)
    return
  }
  // Why: nothing left this copy (e.g. the recovery read failed), so the host can hold no new note of it; earlier debt stays.
  if (!sentBase) {
    return
  }
  const failed = failedWritesByCopy.get(floorKey) ?? {
    owner,
    versions: new Set<string>(),
    removedIds: new Set<string>()
  }
  const before = new Set(sentBase.map((note) => noteVersion(owner, note)))
  for (const note of sent) {
    const version = noteVersion(owner, note)
    if (!before.has(version)) {
      failed.versions.add(version)
      // A legacy host can store this write without its unknown commit metadata.
      if (note.reviewedCommit) {
        failed.versions.add(noteVersion(owner, { ...note, reviewedCommit: undefined }))
      }
    }
  }
  const sentIds = new Set(sent.map((note) => note.id))
  for (const { id } of sentBase) {
    if (!sentIds.has(id)) {
      failed.removedIds.add(id)
    }
  }
  track(floorKey, failed)
}

/** Retires tracking for exactly the copies no longer in the store; a same-id copy on another host keeps its own. */
function sweepDiffCommentFailureOwners(
  state: AppState,
  keys: Iterable<string> = failedWritesByCopy.keys()
): void {
  for (const key of keys) {
    const entry = failedWritesByCopy.get(key)
    if (entry && !hasOwnedCopy(state, entry.owner)) {
      untrack(key)
    }
  }
}

/** Every path that drops a copy shortens a catalog list or removes a host, so one listener retires its tracking. */
export function installDiffCommentFailureOwnerRetirement(store: StoreObserverHost): void {
  store.subscribe((state, previous) => {
    if (failedWritesByCopy.size === 0) {
      return
    }
    // Why lengths: metadata, unread and activity writes replace catalog arrays without removing a row; they cost nothing.
    const hostsLeft =
      lengthOf(state.runtimeEnvironments) < lengthOf(previous.runtimeEnvironments) ||
      state.removedRuntimeEnvironmentIds !== previous.removedRuntimeEnvironmentIds ||
      lengthOf(state.repos) < lengthOf(previous.repos)
    if (
      hostsLeft ||
      lengthOf(selectFolderWorkspaces(state)) < lengthOf(selectFolderWorkspaces(previous)) ||
      lengthOf(state.projectGroups) < lengthOf(previous.projectGroups)
    ) {
      sweepDiffCommentFailureOwners(state)
      return
    }
    const rowsByRepo = selectWorktreesByRepo(state)
    const rowsByRepoBefore = selectWorktreesByRepo(previous)
    const detectedByRepo = selectDetectedWorktreesByRepo(state)
    const detectedByRepoBefore = selectDetectedWorktreesByRepo(previous)
    if (rowsByRepo === rowsByRepoBefore && detectedByRepo === detectedByRepoBefore) {
      return
    }
    for (const [repoId, keys] of trackedKeysByRepo) {
      if (
        lengthOf(rowsByRepo?.[repoId]) < lengthOf(rowsByRepoBefore?.[repoId]) ||
        lengthOf(detectedByRepo?.[repoId]?.worktrees) <
          lengthOf(detectedByRepoBefore?.[repoId]?.worktrees)
      ) {
        sweepDiffCommentFailureOwners(state, keys)
      }
    }
  })
}

/** Retires failed-write note tracking for removed worktrees and folder workspaces. */
export function forgetDiffCommentFailureOwners(worktreeIds: Iterable<string>): void {
  const removed = worktreeIds instanceof Set ? worktreeIds : new Set(worktreeIds)
  if (removed.size === 0 || failedWritesByCopy.size === 0) {
    return
  }
  for (const [key, entry] of failedWritesByCopy) {
    if (removed.has(entry.owner.worktreeId)) {
      untrack(key)
    }
  }
}
