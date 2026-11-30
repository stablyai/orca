import type { AppState } from '../../types'
import type { DiffComment } from '../../../../../shared/file-review/diff-comment-types'
import type { StoreObserverHost } from '../../store-observer-installers'
import { type DIFF_COMMENT_OWNER_INPUTS, findCopyRows } from './worktree-diff-comments-selector'
import { findOwnedFolder, type DiffCommentOwner } from './diff-comment-owner'
import { readDiffCommentsFromHost } from './diff-comment-host-write'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import { selectFolderWorkspaceCopies } from '../../folder-workspaces/folder-workspace-record-index'
import { selectWorktreesByRepo } from '../../workspaces/catalog/workspace-record-fields'
import { findIndexedWorktreeRows } from '@/lib/workspace/ownership/worktree-runtime-owner-index'

// Why: a failed write may still have landed, so until a write succeeds this copy can't name what the host holds.
// The ids are every note this copy listed or tried to write since: only those are its to change on the host.
const ownNoteIdsAfterFailure = new Map<string, { owner: DiffCommentOwner; ids: Set<string> }>()
// The fields that list copies; selection and settings changes never remove one.
const COPY_CATALOG_INPUTS = [
  'worktreesByRepo',
  'detectedWorktreesByRepo',
  'repos',
  'folderWorkspaces',
  'projectGroups',
  'runtimeEnvironments',
  'removedRuntimeEnvironmentIds'
] as const satisfies readonly (typeof DIFF_COMMENT_OWNER_INPUTS)[number][]

// Why: catalog writes are frequent (metadata, activity); a keyed id hit skips resolving the owner, which scans groups.
function idStillListed(state: AppState, owner: DiffCommentOwner): boolean {
  if (owner.kind === 'folder') {
    const scope = parseWorkspaceKey(owner.worktreeId)
    return scope?.type === 'folder'
      ? selectFolderWorkspaceCopies(state, scope.folderWorkspaceId).length > 0
      : false
  }
  return (
    findIndexedWorktreeRows(
      selectWorktreesByRepo(state),
      getRepoIdFromWorktreeId(owner.worktreeId),
      owner.worktreeId
    ).length > 0
  )
}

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
  stillListed?: (state: AppState, owner: DiffCommentOwner) => boolean
): void {
  for (const [key, entry] of ownNoteIdsAfterFailure) {
    if (!stillListed?.(state, entry.owner) && !hasOwnedCopy(state, entry.owner)) {
      ownNoteIdsAfterFailure.delete(key)
    }
  }
}

/** Every path that drops a copy changes a catalog input, so one listener retires its tracking whichever path it was. */
export function installDiffCommentFailureOwnerRetirement(store: StoreObserverHost): void {
  store.subscribe((state, previous) => {
    if (
      ownNoteIdsAfterFailure.size > 0 &&
      COPY_CATALOG_INPUTS.some((key) => state[key] !== previous[key])
    ) {
      sweepDiffCommentFailureOwners(state, idStillListed)
    }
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
