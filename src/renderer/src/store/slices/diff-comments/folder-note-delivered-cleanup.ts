import type { AppState } from '../../types'
import type { DiffComment } from '../../../../../shared/file-review/diff-comment-types'
import {
  createDeliveredDiffCommentMatcher,
  matchesDeliveredDiffComment,
  type DiffCommentDeliverySnapshot
} from '../../../../../shared/file-review/diff-comment-mutation'
import { ABSENT_NOTE_VERSION } from '../../../../../shared/file-review/folder-diff-comment-merge'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { diffCommentOwnerKey } from './diff-comment-owner'
import {
  holdFolderNoteCleanup,
  latestQueuedActionsTouching,
  nextFolderNoteSeq,
  NOTHING_SATISFIED,
  ownedFolderRow,
  type FolderNoteAction,
  type FolderNoteScope,
  type FolderOwner
} from './folder-note-actions'
import { unmetDependencies } from './folder-note-dependencies'
import { recordFolderNotesFence } from './folder-note-fence'
import {
  FolderNoteWriteNotSentError,
  isDefinitiveFolderNoteRefusal,
  mergeFolderDiffComments
} from './folder-note-merge-call'
import {
  adoptHostList,
  catalogGenerationOf,
  isCurrentCopy,
  noticeOutsideReplacement,
  protectedCopies,
  publish,
  retireIfReplaced,
  sentActions,
  settle,
  type ProtectedCopy,
  type Set
} from './folder-note-protected-copy'
import { FolderNoteNotSavedError } from './folder-note-protection'
import { afterSettle } from './folder-note-reconcile'
import {
  checkFolderNoteReceipt,
  folderNoteRequest,
  isDefinitiveRefusalReply
} from './folder-note-receipt'

export function captureFolderDeliveryOwner(get: () => AppState, owner: FolderOwner) {
  const createdAt = ownedFolderRow(get(), owner)?.createdAt
  const revision = () =>
    owner.runtimeEnvironmentId
      ? getRuntimeEnvironmentRevision(owner.runtimeEnvironmentId)
      : undefined
  const pairingRevision = revision()
  let live = createdAt !== undefined
  let checked: WeakRef<AppState> | undefined
  return {
    createdAt,
    pairingRevision,
    isLive: () => {
      live &&= revision() === pairingRevision
      const state = get()
      if (live && state !== checked?.deref()) {
        live = ownedFolderRow(state, owner)?.createdAt === createdAt
        checked = new WeakRef(state)
      }
      return live
    }
  }
}

export function captureFolderDeliveredCleanup(args: {
  owner: FolderOwner
  get: () => AppState
  set: Set
  snapshots: readonly DiffCommentDeliverySnapshot[]
  delivered: readonly DiffCommentDeliverySnapshot[]
  floorGuard: (displayed: readonly DiffComment[] | undefined) => () => boolean
  reconcileFloor: (
    reconcile: (notes: DiffComment[]) => DiffComment[] | null,
    publishCleanup: () => void
  ) => void
  // Removed revisions whose receipt a newer observation overtook: the caller keeps them out of Send.
  onUncertain: (removed: readonly DiffCommentDeliverySnapshot[]) => void
}) {
  const { owner, get, set, snapshots, delivered, reconcileFloor } = args
  const copyKey = diffCommentOwnerKey(owner)
  const incarnation = captureFolderDeliveryOwner(get, owner)
  const seq = nextFolderNoteSeq()
  const initialCopy = protectedCopies.get(copyKey)
  const shown = new Map(
    (ownedFolderRow(get(), owner)?.diffComments ?? []).map((note) => [note.id, note])
  )
  const matches = createDeliveredDiffCommentMatcher(delivered)
  const scope: FolderNoteScope = { matches: (_, note) => !!note && matches(note), holds: 'cleared' }
  const borrowed = latestQueuedActionsTouching(copyKey, scope, {
    shown,
    except: new Set(snapshots.map((note) => note.id))
  })
  if (initialCopy) {
    initialCopy.waiters += 1
  }
  const release = holdFolderNoteCleanup(copyKey, seq)

  return {
    isLive: () => !initialCopy?.retired && incarnation.isLive(),
    finish() {
      release()
      if (initialCopy) {
        initialCopy.waiters -= 1
      }
      const copy = protectedCopies.get(copyKey)
      if (copy && incarnation.isLive()) {
        afterSettle(copy, get, set)
      }
    },
    async runProtected(): Promise<boolean> {
      const copy = protectedCopies.get(copyKey)
      const createdAt = incarnation.createdAt
      if (!incarnation.isLive() || createdAt === undefined || initialCopy?.retired) {
        throw new FolderNoteNotSavedError('host changed')
      }
      if (!copy) {
        return false
      }
      if (!noticeOutsideReplacement(copy, get) || unmetDependencies(copy, borrowed, scope).length) {
        throw new FolderNoteNotSavedError('unconfirmed')
      }
      if (!snapshots.length) {
        return true
      }
      const request = {
        ...folderNoteRequest(
          owner,
          { seq, before: new Map(), delta: new Map() },
          'merge',
          createdAt
        ),
        mode: 'clear-delivered' as const,
        deliveredDiffCommentSnapshots: [...snapshots]
      }
      const sameFloor = args.floorGuard(copy.shown)
      const generation = copy.observationGeneration
      const markFailed = (uncertain: boolean): void => {
        if (isCurrentCopy(copy)) {
          copy.failed = true
          copy.lastRunAcknowledged = false
          copy.ackGeneration = undefined
          copy.dirty ||= uncertain
        }
      }
      let reply: unknown
      try {
        reply = await mergeFolderDiffComments(owner, request, () => {
          if (!incarnation.isLive() || !isCurrentCopy(copy) || !retireIfReplaced(copy, get)) {
            throw new FolderNoteWriteNotSentError('host changed')
          }
        })
      } catch (error) {
        markFailed(!isDefinitiveFolderNoteRefusal(error))
        throw error
      }
      const checked = checkFolderNoteReceipt(reply, request)
      if (!checked?.removedDeliveredIds) {
        const refusal = isDefinitiveRefusalReply(reply, request)
        markFailed(!refusal)
        throw new FolderNoteNotSavedError(refusal ?? 'unverifiable reply')
      }
      const removed = checked.removedDeliveredIds
      if (!incarnation.isLive() || !isCurrentCopy(copy) || !noticeOutsideReplacement(copy, get)) {
        return true
      }
      // A cleanup never arms the acknowledged tail by itself (only an acknowledged action does), but
      // a tail it follows now ends only on evidence claimed after this commit: a fetch claimed
      // later, or a host list. A fetch claimed before it could still show the removed revision.
      if (copy.lastRunAcknowledged) {
        copy.ackGeneration = catalogGenerationOf(copy, get)
      }
      const expected = new Map(snapshots.map((snapshot) => [snapshot.id, snapshot]))
      const edits = firstEditsAfter(copy.pending, seq, incarnation, expected, removed)
      const current = copy.observationGeneration === generation
      const proven = current && sameFloor()
      if (!proven) {
        // The receipt no longer says what queued edits rest on: an edit made from the removed
        // revision would overwrite a peer's re-add, so it is refused before it reaches the host.
        refuseEditsFromRemoved(copy, edits, expected)
      }
      if (!current) {
        // A newer observation: this receipt cannot say what the display shows now. Only a host list
        // settles the note: a local copy reads at its quiet tail; a paired one never reads on its
        // own and waits for its next acknowledged write or catalog fetch, so the removed revision
        // stays out of Send meanwhile.
        copy.dirty = true
        copy.readAttempts = 0
        args.onUncertain(snapshots.filter((note) => removed.has(note.id)))
        reconcileFloor(
          () => null,
          () => publish(copy, get, set)
        )
        return true
      }
      const absent = new Set(
        checked.verdict
          .filter((entry) => entry.version === ABSENT_NOTE_VERSION)
          .map((entry) => entry.id)
      )
      const returned = new Map(checked.snapshot?.map((note) => [note.id, note]))
      const observed = catalogGenerationOf(copy, get)
      for (const { id } of checked.verdict) {
        const held = returned.get(id)
        copy.confirmed.set(id, {
          known: absent.has(id) || !!held,
          note: held,
          relocated: false,
          generation: observed
        })
      }
      if (proven) {
        // A checked removal on the same floor turns only the first direct edit into add-if-absent.
        for (const [id, action] of edits) {
          const before = action.before.get(id)
          const after = action.delta.get(id)
          const snapshot = expected.get(id)
          if (
            before &&
            after &&
            snapshot &&
            matchesDeliveredDiffComment(before, snapshot) &&
            !matchesDeliveredDiffComment(after, snapshot)
          ) {
            action.before.delete(id)
          }
        }
      }
      reconcileFloor(
        (notes) => {
          if (!sameFloor()) {
            return null
          }
          let changed = false
          const next = notes.flatMap((note) => {
            const snapshot = expected.get(note.id)
            if (!snapshot || !matchesDeliveredDiffComment(note, snapshot)) {
              return [note]
            }
            const replacement = returned.get(note.id)
            if (!absent.has(note.id) && !replacement) {
              return [note]
            }
            changed = true
            return replacement ? [replacement] : []
          })
          return changed ? next : null
        },
        () => {
          if (checked.snapshot) {
            adoptHostList(copy, get, checked.snapshot)
          } else {
            copy.dirty = true
            recordFolderNotesFence(get, copy.owner)
          }
          publish(copy, get, set)
        }
      )
      return true
    }
  }
}

/**
 * Per removed id, the first queued action of this incarnation made after the cleanup that changes
 * it. Only that action can rest on the exact delivered revision the receipt proved removed.
 */
function firstEditsAfter(
  pending: readonly FolderNoteAction[],
  seq: number,
  incarnation: { createdAt: number | undefined; pairingRevision: number | undefined },
  expected: ReadonlyMap<string, DiffCommentDeliverySnapshot>,
  removed: ReadonlySet<string>
): Map<string, FolderNoteAction> {
  const first = new Map<string, FolderNoteAction>()
  for (const action of pending) {
    if (
      action.seq <= seq ||
      action.refusedUnsent ||
      action.expectedCreatedAt !== incarnation.createdAt ||
      action.pairingRevision !== incarnation.pairingRevision
    ) {
      continue
    }
    for (const id of action.delta.keys()) {
      if (expected.has(id) && removed.has(id) && !first.has(id)) {
        first.set(id, action)
      }
    }
  }
  return first
}

/**
 * Refuses, unsent, each first action made from the exact removed revision and every later queued
 * action on that note (they carry its base forward). Each settles its caller with nothing done.
 */
function refuseEditsFromRemoved(
  copy: ProtectedCopy,
  edits: ReadonlyMap<string, FolderNoteAction>,
  expected: ReadonlyMap<string, DiffCommentDeliverySnapshot>
): void {
  for (const [id, first] of edits) {
    const before = first.before.get(id)
    const snapshot = expected.get(id)
    if (!before || !snapshot || !matchesDeliveredDiffComment(before, snapshot)) {
      continue
    }
    for (const action of copy.pending.filter((entry) => entry.seq >= first.seq)) {
      if (action.delta.has(id) && !action.refusedUnsent && !sentActions.has(action)) {
        action.refusedUnsent = 'unconfirmed'
        settle(copy, action, NOTHING_SATISFIED)
      }
    }
  }
}
