import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { DiffComment } from '../../../../../shared/file-review/diff-comment-types'
import { findCopyRows } from './worktree-diff-comments-selector'
import {
  diffCommentOwnerKey,
  findOwnedFolder,
  readOwnedDiffComments,
  type DiffCommentOwner
} from './diff-comment-owner'
import type { getExecutionHostIdForFolderWorkspace } from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import { writeDiffCommentsToHost } from './diff-comment-host-write'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  enterFolderNoteProtection,
  isFolderNoteProtectionActive,
  refreshProtectedFolderDisplay,
  runProtectedFolderNoteAction,
  settleOrdinaryFolderNoteAction,
  trackFolderNoteAction
} from './folder-note-protection'
import { normalizeDiffComment } from './diff-comment-normalize'
import { mutateDiffComments, rollback } from './diff-comment-state-mutation'
import type { FolderNoteScope } from './folder-note-actions'
import { recordReconciledSwap } from './diff-comment-reconciled-arrays'
import {
  clearDiffCommentFailureOwner,
  recordDiffCommentFailureOwner,
  resolveDiffCommentsBaseAfterFailure
} from './diff-comment-failure-owners'

export { normalizeDiffComment, mutateDiffComments }

// Why: IPC writes aren't ordered, so serialize per worktree to stop an older snapshot from overwriting a newer one on disk.
const persistQueueByWorktree = new Map<string, Promise<void>>()

// Why: twins share a queue (one id), but each keeps its own rollback floor and mutation chain.
const floorKeysByQueue = new Map<string, Set<string>>()

// Why: rollback must converge to what actually reached disk; in a burst of failed writes each mutation's own predecessor is stale.
const lastPersistedByQueue = new Map<string, DiffComment[] | undefined>()

// Why: the floor is only valid across an unbroken mutation chain; this is how an out-of-band replacement mid-burst is detected.
const lastMutationNextByQueue = new Map<string, DiffComment[]>()

// Why: bumped on every re-seed, so an in-flight write can tell whether the floor it captured is still the current one.
const floorSeedEpochByQueue = new Map<string, number>()

/** One change to one copy's notes; the owner alone says which rows it reads, writes and rolls back. */
export type DiffCommentMutation = {
  owner: DiffCommentOwner
  previous: DiffComment[] | undefined
  next: DiffComment[]
  // Notes the action is about beyond those it changes (a clear's scope); folder recovery checks them.
  scope?: FolderNoteScope
}

function folderExecutionHostIdOf(
  owner: DiffCommentOwner
): ReturnType<typeof getExecutionHostIdForFolderWorkspace> | undefined {
  return owner.kind === 'folder' ? owner.executionHostId : undefined
}

// Why: one key for the queue and both bookkeeping maps, so they can never drift apart.
function persistQueueKey(
  worktreeId: string,
  folderExecutionHostId?: ReturnType<typeof getExecutionHostIdForFolderWorkspace>
): string {
  return folderExecutionHostId ? `${folderExecutionHostId}\0${worktreeId}` : worktreeId
}

function enqueueDiffCommentWrite(queueKey: string, run: () => Promise<void>): Promise<void> {
  const prior = persistQueueByWorktree.get(queueKey) ?? Promise.resolve()
  const next = prior.then(run, run)
  persistQueueByWorktree.set(queueKey, next)
  const release = (): void => releaseQueueTail(queueKey, next)
  next.then(release, release)
  return next
}

export function enqueueDiffCommentHostWrite(
  owner: DiffCommentOwner,
  run: () => Promise<void>
): Promise<void> {
  return enqueueDiffCommentWrite(
    persistQueueKey(owner.worktreeId, folderExecutionHostIdOf(owner)),
    run
  )
}

export function captureDiffCommentQueueFloor(
  owner: DiffCommentOwner,
  displayed: readonly DiffComment[] | undefined
): () => boolean {
  const key = diffCommentOwnerKey(owner)
  const epoch = floorSeedEpochByQueue.get(key)
  return () => {
    const current = floorSeedEpochByQueue.get(key)
    // A failed write or a recovery read can leave the old tail's pointer behind.
    // Trust one reseed only when the younger edit used the exact list shown at handoff.
    return (
      current === epoch ||
      (current === (epoch ?? 0) + 1 &&
        lastPersistedByQueue.has(key) &&
        lastPersistedByQueue.get(key) === displayed)
    )
  }
}

export function reconcileDiffCommentQueueFloor(
  set: Parameters<StateCreator<AppState>>[0],
  owner: DiffCommentOwner,
  reconcile: (notes: DiffComment[]) => DiffComment[] | null,
  protectedDisplay?: { get: () => AppState; publish: () => void }
): void {
  // A queued optimistic write must diff against the same receipt result as the visible list.
  const floorKey = diffCommentOwnerKey(owner)
  const floor = lastPersistedByQueue.get(floorKey)
  if (floor) {
    lastPersistedByQueue.set(floorKey, reconcile(floor) ?? floor)
  }
  if (protectedDisplay) {
    const previous = readOwnedDiffComments(protectedDisplay.get(), owner)
    protectedDisplay.publish()
    const next = readOwnedDiffComments(protectedDisplay.get(), owner)
    if (previous && next && previous !== next) {
      recordReconciledSwap(previous, next)
      if (lastMutationNextByQueue.get(floorKey) === previous) {
        lastMutationNextByQueue.set(floorKey, next)
      }
    }
    return
  }
  const mutation = mutateDiffComments(set, owner, reconcile)
  if (mutation?.previous) {
    recordReconciledSwap(mutation.previous, mutation.next)
  }
  if (mutation && lastMutationNextByQueue.get(floorKey) === mutation.previous) {
    lastMutationNextByQueue.set(floorKey, mutation.next)
  }
}

// Why: chain each write onto the prior promise so writes land in call order; both then handlers keep the chain alive past a failure.
// Why: queued work reads the latest list at dequeue time, and the returned promise settles for THIS write.
// Why: this promise rejects only after this write's rollback has been applied — callers must not roll back themselves.
export function enqueueDiffCommentPersist(
  set: Parameters<StateCreator<AppState>>[0],
  worktreeId: string,
  get: () => AppState,
  mutation: DiffCommentMutation
): Promise<void> {
  const folderExecutionHostId = folderExecutionHostIdOf(mutation.owner)
  const queueKey = persistQueueKey(worktreeId, folderExecutionHostId)
  // Copies sharing an id share one queue; each keeps its own floor, so a floor never restores another copy.
  const floorKey = diffCommentOwnerKey(mutation.owner)
  floorKeysByQueue.set(queueKey, (floorKeysByQueue.get(queueKey) ?? new Set()).add(floorKey))
  // Why: an idle queue means disk still holds the pre-mutation list, so that list is this burst's rollback floor.
  // If previous differs from last mutation’s next, hydration/refresh/push broke the chain; reseed floor before enqueue makes has true.
  const chainBroken = lastMutationNextByQueue.get(floorKey) !== mutation.previous
  if (
    !persistQueueByWorktree.has(queueKey) ||
    !lastMutationNextByQueue.has(floorKey) ||
    chainBroken
  ) {
    lastPersistedByQueue.set(floorKey, mutation.previous)
    floorSeedEpochByQueue.set(floorKey, (floorSeedEpochByQueue.get(floorKey) ?? 0) + 1)
  }
  lastMutationNextByQueue.set(floorKey, mutation.next)
  const folderOwner = mutation.owner.kind === 'folder' ? mutation.owner : null
  const folderAction = folderOwner
    ? trackFolderNoteAction({
        copyKey: floorKey,
        owner: folderOwner,
        get,
        previous: mutation.previous,
        next: mutation.next,
        scope: mutation.scope
      })
    : null
  if (folderOwner) {
    refreshProtectedFolderDisplay(floorKey, get, set)
  }
  // Runs behind every queued write of this copy, ahead of any enqueued later.
  const enqueueRead = (task: () => Promise<void>): void => {
    void enqueueDiffCommentWrite(queueKey, task)
  }
  const run = async (): Promise<void> => {
    // Why: after a failed folder save, every queued write is one merge-only action (see folder-note-protection);
    // one refused unsent (its row replaced, or past the backlog bound) never becomes an ordinary write.
    if (folderAction && (isFolderNoteProtectionActive(floorKey) || folderAction.refusedUnsent)) {
      return runProtectedFolderNoteAction({ copyKey: floorKey, action: folderAction, get, set })
    }
    // Capture epoch at dequeue with coalesced stateList; enqueue-time epochs would reject floors spanning chain breaks.
    const seedEpoch = floorSeedEpochByQueue.get(floorKey)
    // Retain state-side array rather than disk-normalized clone so rollback preserves getDiffComments identity.
    let stateList: DiffComment[] | undefined
    const floor = (
      (lastPersistedByQueue.has(floorKey)
        ? lastPersistedByQueue.get(floorKey)
        : mutation.previous) ?? []
    ).map(normalizeDiffComment)
    let sent: DiffComment[] = []
    let writeAttempted = false
    try {
      const scope = parseWorkspaceKey(worktreeId)
      if (scope?.type === 'folder' && mutation.owner.kind === 'folder') {
        const folderWorkspace = findOwnedFolder(get(), mutation.owner)
        if (!folderWorkspace) {
          throw new Error('The workspace copy is gone; review notes were not saved.')
        }
        stateList = folderWorkspace.diffComments
      } else if (mutation.owner.kind === 'worktree') {
        const rows = findCopyRows(get(), worktreeId, mutation.owner.authority)
        // Why: the copy these notes were made on is gone; never send another's list.
        if (rows.length === 0) {
          throw new Error('The workspace copy is gone; review notes were not saved.')
        }
        stateList = rows.at(-1)?.diffComments
      } else {
        return
      }
      const requested = (stateList ?? []).map(normalizeDiffComment)
      sent = requested
      const base = folderOwner
        ? floor
        : resolveDiffCommentsBaseAfterFailure({
            floorKey,
            owner: mutation.owner,
            floor,
            requested,
            normalize: normalizeDiffComment
          })
      const diffCommentsBase = base instanceof Promise ? await base : base
      writeAttempted = true
      await writeDiffCommentsToHost(mutation.owner, { diffComments: requested, diffCommentsBase })
    } catch (err) {
      // Why: converge to what actually landed; rollback's identity guard no-ops when a later mutation owns the array.
      // Why: `has()`, not `get() ?? …` — an absent entry and a legitimately-`undefined` floor are different things.
      const rollbackFloor = lastPersistedByQueue.has(floorKey)
        ? lastPersistedByQueue.get(floorKey)
        : mutation.previous
      rollback(set, worktreeId, rollbackFloor, mutation)
      if (folderOwner && folderAction) {
        // The failed write may have landed: later writes of this copy stay merge-only until one is acknowledged.
        enterFolderNoteProtection({
          copyKey: floorKey,
          owner: folderOwner,
          failed: folderAction,
          floor: (rollbackFloor ?? []).map(normalizeDiffComment),
          queueArrays: [rollbackFloor, lastMutationNextByQueue.get(floorKey)],
          get,
          set,
          enqueueRead
        })
        throw err
      }
      recordDiffCommentFailureOwner({
        state: get(),
        floorKey,
        owner: mutation.owner,
        writeAttempted,
        floor,
        sent
      })
      throw err
    }
    clearDiffCommentFailureOwner(floorKey)
    if (folderAction) {
      settleOrdinaryFolderNoteAction(floorKey, folderAction)
    }
    // Out-of-band replacement during await reseeded floor; never restore the older captured list as floor.
    if (floorSeedEpochByQueue.get(floorKey) === seedEpoch) {
      lastPersistedByQueue.set(floorKey, stateList)
    }
  }
  return enqueueDiffCommentWrite(queueKey, run)
}

// Shared by writes and reads: whichever is the queue's last task frees the floors it kept.
function releaseQueueTail(queueKey: string, task: Promise<void>): void {
  if (persistQueueByWorktree.get(queueKey) !== task) {
    return
  }
  persistQueueByWorktree.delete(queueKey)
  // Why: tail-guarded only; a mid-burst delete would strand the remaining writes of the burst without a floor.
  for (const key of floorKeysByQueue.get(queueKey) ?? []) {
    lastPersistedByQueue.delete(key)
    lastMutationNextByQueue.delete(key)
    floorSeedEpochByQueue.delete(key)
  }
  floorKeysByQueue.delete(queueKey)
}

/** Test seam: how many queue and floor entries are still held, across every copy. */
export function diffCommentQueueEntriesForTests(): number {
  return (
    persistQueueByWorktree.size +
    floorKeysByQueue.size +
    lastPersistedByQueue.size +
    lastMutationNextByQueue.size +
    floorSeedEpochByQueue.size
  )
}

/** Test seam: forget every queue and floor between cases, since test files can share this module. */
export function resetDiffCommentPersistenceForTests(): void {
  persistQueueByWorktree.clear()
  floorKeysByQueue.clear()
  lastPersistedByQueue.clear()
  lastMutationNextByQueue.clear()
  floorSeedEpochByQueue.clear()
}
