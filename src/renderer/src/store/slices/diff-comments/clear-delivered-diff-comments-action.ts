import {
  createDeliveredDiffCommentMatcher,
  filterRevisionsStillListed,
  type DiffCommentDeliverySnapshot
} from '../../../../../shared/file-review/diff-comment-mutation'
import {
  diffCommentSendKey,
  holdNotesForSend,
  suppressDeliveredNotesForSession
} from '@/components/notes/delivery/notes-send-in-flight'
import { captureFolderDeliveryOwner } from './folder-note-delivered-cleanup'
import { enqueueDeliveredDiffCommentCleanup } from './diff-comment-delivery-cleanup'
import {
  dismissSentNotesStillListedToast,
  showSentNotesStillListedToast
} from './sent-notes-still-listed-toast'
import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import { enqueueDiffCommentPersist, mutateDiffComments } from './diff-comment-persistence'
import {
  diffCommentOwnerKey,
  readOwnedDiffComments,
  type DiffCommentOwner
} from './diff-comment-owner'
import {
  awaitProtectedFolderNoteDependency as settledNoop,
  isFolderNoteProtectionActive
} from './folder-note-protection'
import {
  backlogFull,
  recordReviewNoteInteraction,
  reportLostDiffCommentOwner
} from './diff-comment-slice-helpers'

const cleanupsInFlight = new Map<string, Promise<boolean>>()

function markDeliveredDiffCommentsSent(
  set: Parameters<StateCreator<AppState>>[0],
  get: () => AppState,
  owner: DiffCommentOwner,
  snapshots: readonly DiffCommentDeliverySnapshot[]
): void {
  const sentAt = Date.now()
  const isDelivered = createDeliveredDiffCommentMatcher(snapshots)
  const mutation = mutateDiffComments(set, owner, (existing) => {
    let changed = false
    const next = existing.map((note) => {
      // Only the delivered revision: a note edited since keeps its new text sendable.
      if (note.sentAt || !isDelivered(note)) {
        return note
      }
      changed = true
      return { ...note, sentAt }
    })
    return changed ? next : null
  })
  if (mutation) {
    enqueueDiffCommentPersist(set, owner.worktreeId, get, mutation).catch((err: unknown) => {
      console.error('Failed to persist diff comments:', err)
    })
  }
}

export function createClearDeliveredDiffCommentsAction(
  set: Parameters<StateCreator<AppState>>[0],
  get: () => AppState
) {
  return async (
    owner: DiffCommentOwner,
    comments: readonly DiffCommentDeliverySnapshot[]
  ): Promise<boolean> => {
    const shown = readOwnedDiffComments(get(), owner)
    if (!shown) {
      reportLostDiffCommentOwner('clear')
      return false
    }
    const folder = owner.kind === 'folder' ? captureFolderDeliveryOwner(get, owner) : null
    const active = !!folder && isFolderNoteProtectionActive(diffCommentOwnerKey(owner))
    const cleanupKey = (note: DiffCommentDeliverySnapshot): string =>
      JSON.stringify([diffCommentSendKey(owner, note), folder?.createdAt, folder?.pairingRevision])
    const joined = new Set<Promise<boolean>>()
    const unique = new Map<string, DiffCommentDeliverySnapshot>()
    for (const note of comments) {
      const key = cleanupKey(note)
      const running = cleanupsInFlight.get(key)
      if (running) {
        if (folder) {
          joined.add(running)
        }
      } else {
        unique.set(key, note)
      }
    }
    const delivered = [...unique.values()]
    const pending = filterRevisionsStillListed(delivered, shown)
    if (!pending.length && (!active || !delivered.length)) {
      return (await Promise.all(joined)).every(Boolean)
    }
    const confirmed = folder ? delivered : pending
    const keys = confirmed.map((note) => diffCommentSendKey(owner, note))
    let protectedCleanup = active
    const run = async () => {
      if (!pending.length) {
        const matches = createDeliveredDiffCommentMatcher(delivered)
        if (
          !(await settledNoop(owner, {
            matches: (_, note) => !!note && matches(note),
            holds: 'cleared'
          }))
        ) {
          throw new Error('The delivered cleanup depends on an unconfirmed note change.')
        }
        return
      }
      if (backlogFull(owner)) {
        throw new Error('Too many unsaved review note changes.')
      }
      await enqueueDeliveredDiffCommentCleanup(set, get, owner, pending, {
        snapshots: delivered,
        onProtected: () => {
          protectedCleanup = true
        },
        // Removed on the host, but a newer observation overtook the receipt: held out of Send at
        // once (before the hold releases, and before a quiet-tail read could list the note gone)
        // until a host list or the row's end settles them; a paired copy never reads on its own.
        onUncertain: (removed) => {
          if (folder) {
            suppressDeliveredNotesForSession(owner, removed, folder.isLive)
          }
        }
      })
    }
    const outcome = run().then(
      () => {
        if (!folder || folder.isLive()) {
          dismissSentNotesStillListedToast()
        }
        return true
      },
      (err: unknown) => {
        console.error('Failed to remove delivered review notes:', err)
        if (folder && !folder.isLive()) {
          return false
        }
        if (protectedCleanup && folder) {
          suppressDeliveredNotesForSession(owner, confirmed, folder.isLive)
        } else {
          markDeliveredDiffCommentsSent(set, get, owner, pending)
        }
        showSentNotesStillListedToast(() => {
          if (!folder || folder.isLive()) {
            void get().clearDeliveredDiffComments(owner, protectedCleanup ? confirmed : pending)
          }
        })
        return false
      }
    )
    for (const note of confirmed) {
      cleanupsInFlight.set(cleanupKey(note), outcome)
    }
    holdNotesForSend(keys, outcome)
    const ok = await outcome
    for (const note of confirmed) {
      cleanupsInFlight.delete(cleanupKey(note))
    }
    if (ok && (!folder || folder.isLive())) {
      recordReviewNoteInteraction(get)
    }
    return ok && (await Promise.all(joined)).every(Boolean)
  }
}
