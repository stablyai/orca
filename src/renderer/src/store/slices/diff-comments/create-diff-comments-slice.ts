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
import type { DiffComment } from '../../../../../shared/file-review/diff-comment-types'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { isMarkdownComment } from '@/lib/source-control/review/comments/diff-comment-compat'
import {
  enqueueDiffCommentPersist,
  mutateDiffComments,
  normalizeDiffComment
} from './diff-comment-persistence'
import { selectWorktreeDiffCommentsOrEmpty } from './worktree-diff-comments-selector'
import {
  diffCommentOwnerKey,
  readOwnedDiffComments,
  type DiffCommentOwner
} from './diff-comment-owner'
// Why: on a protected folder copy a no-op can only look like one because of queued actions; it takes their outcome.
import {
  awaitProtectedFolderNoteDependency as settledNoop,
  isFolderNoteProtectionActive
} from './folder-note-protection'
import type { FolderNoteScope } from './folder-note-actions'
import {
  backlogFull,
  recordReviewNoteInteraction,
  reportLostDiffCommentOwner
} from './diff-comment-slice-helpers'

export type DiffCommentsSlice = {
  getDiffComments: (worktreeId: string | null | undefined) => DiffComment[]
  addDiffComment: (
    owner: DiffCommentOwner,
    input: Omit<DiffComment, 'id' | 'createdAt'>
  ) => Promise<DiffComment | null>
  updateDiffComment: (owner: DiffCommentOwner, commentId: string, body: string) => Promise<boolean>
  clearDeliveredDiffComments: (
    owner: DiffCommentOwner,
    comments: readonly DiffCommentDeliverySnapshot[]
  ) => Promise<boolean>
  markDiffCommentsSent: (
    owner: DiffCommentOwner,
    commentIds: readonly string[],
    sentAt?: number
  ) => Promise<boolean>
  deleteDiffComment: (owner: DiffCommentOwner, commentId: string) => Promise<void>
  deleteDiffCommentsByIds: (owner: DiffCommentOwner, ids: readonly string[]) => Promise<boolean>
  clearDiffComments: (
    owner: DiffCommentOwner,
    options?: DiffCommentsClearOptions
  ) => Promise<boolean>
  clearDiffCommentsForFile: (
    owner: DiffCommentOwner,
    filePath: string,
    options?: DiffCommentsClearOptions
  ) => Promise<boolean>
}

export type DiffCommentsClearOptions = {
  // Why: markdown notes hidden by the Markdown Review Notes setting must survive a clear the user can't see them in.
  keepMarkdownNotes?: boolean
}

export type { DiffCommentDeliverySnapshot } from '../../../../../shared/file-review/diff-comment-mutation'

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

// Why: best-effort telemetry runs only after the note is on disk, so a throw here must not report a failed save.
export const createDiffCommentsSlice: StateCreator<AppState, [], [], DiffCommentsSlice> = (
  set,
  get
) => ({
  // Why the shared selector: rendered surfaces and actions must read the same twin's notes.
  getDiffComments: (worktreeId) => selectWorktreeDiffCommentsOrEmpty(get(), worktreeId),

  addDiffComment: async (owner, input) => {
    if (
      !readOwnedDiffComments(get(), owner) ||
      owner.worktreeId !== input.worktreeId ||
      backlogFull(owner)
    ) {
      return null
    }
    const comment: DiffComment = normalizeDiffComment({
      ...input,
      id: createNonSecureContextUuid(),
      createdAt: Date.now()
    })
    const result = mutateDiffComments(set, owner, (existing) => [...existing, comment])
    if (!result) {
      return null
    }
    try {
      // Why: serialize through the per-worktree queue so concurrent writes can't land on disk out of call order.
      await enqueueDiffCommentPersist(set, input.worktreeId, get, result)
    } catch (err) {
      console.error('Failed to persist diff comments:', err)
      return null
    }
    recordReviewNoteInteraction(get)
    return comment
  },

  updateDiffComment: async (owner, commentId, body) => {
    if (!readOwnedDiffComments(get(), owner)) {
      reportLostDiffCommentOwner('save')
      return false
    }
    const worktreeId = owner.worktreeId
    // Why: reject an empty edit so we never save a note that renders as a blank card; false means "not committed", keep the editor open.
    const trimmed = body.trim()
    if (!trimmed || backlogFull(owner)) {
      return false
    }

    // Missing notes return false to keep draft; unchanged body returns true to close editor without mutation.
    const existing = readOwnedDiffComments(get(), owner) ?? []
    const existingIdx = existing.findIndex((c) => c.id === commentId)
    if (existingIdx === -1) {
      return false
    }
    if (existing[existingIdx].body === trimmed) {
      return settledNoop(owner, { matches: (id) => id === commentId, holds: 'version' })
    }

    const result = mutateDiffComments(set, owner, (current) => {
      const idx = current.findIndex((c) => c.id === commentId)
      if (idx === -1) {
        return null
      }
      if (current[idx].body === trimmed) {
        return null
      }
      const next = current.slice()
      // Why: editing a sent note makes the agent's copy stale, so reset sentAt to re-queue it for the next Send.
      const previous = current[idx]
      next[idx] = {
        ...previous,
        body: trimmed,
        sentAt: undefined,
        ...(owner.kind === 'folder'
          ? { updatedAt: Math.max(Date.now(), (previous.updatedAt ?? previous.createdAt) + 1) }
          : {})
      }
      return next
    })
    if (!result) {
      // Why: comment vanished or the same body was already written between pre-check and set; treat as success so the editor closes.
      return settledNoop(owner, { matches: (id) => id === commentId, holds: 'version' })
    }
    try {
      await enqueueDiffCommentPersist(set, worktreeId, get, result)
      return true
    } catch (err) {
      console.error('Failed to persist diff comments:', err)
      return false
    }
  },

  clearDeliveredDiffComments: async (owner, comments) => {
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
          suppressDeliveredNotesForSession(keys, folder.isLive)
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
  },

  markDiffCommentsSent: async (owner, commentIds, sentAt = Date.now()) => {
    if (!readOwnedDiffComments(get(), owner)) {
      return false
    }
    const worktreeId = owner.worktreeId
    if (commentIds.length === 0) {
      return true
    }
    if (backlogFull(owner)) {
      return false
    }
    const ids = new Set(commentIds)
    const inScope: FolderNoteScope = { matches: (id) => ids.has(id), holds: 'sent' }
    const result = mutateDiffComments(
      set,
      owner,
      (existing) => {
        let changed = false
        const next = existing.map((comment) => {
          if (!ids.has(comment.id) || comment.sentAt === sentAt) {
            return comment
          }
          changed = true
          return { ...comment, sentAt }
        })
        return changed ? next : null
      },
      inScope
    )
    if (!result) {
      return settledNoop(owner, inScope)
    }
    try {
      await enqueueDiffCommentPersist(set, worktreeId, get, result)
    } catch (err) {
      console.error('Failed to persist diff comments:', err)
      return false
    }
    recordReviewNoteInteraction(get)
    return true
  },

  deleteDiffComment: async (owner, commentId) => {
    if (!readOwnedDiffComments(get(), owner)) {
      reportLostDiffCommentOwner('clear')
      return
    }
    if (backlogFull(owner)) {
      return
    }
    const worktreeId = owner.worktreeId
    const result = mutateDiffComments(set, owner, (existing) => {
      const next = existing.filter((c) => c.id !== commentId)
      return next.length === existing.length ? null : next
    })
    if (!result) {
      return
    }
    try {
      // Why: serialize through the per-worktree queue so concurrent writes can't land out of call order.
      await enqueueDiffCommentPersist(set, worktreeId, get, result)
    } catch (err) {
      console.error('Failed to persist diff comments:', err)
    }
  },

  deleteDiffCommentsByIds: async (owner, ids) => {
    if (!readOwnedDiffComments(get(), owner) || backlogFull(owner)) {
      return false
    }
    const targets = new Set(ids)
    const scope: FolderNoteScope = { matches: (id) => targets.has(id), holds: 'cleared' }
    const mutation = mutateDiffComments(
      set,
      owner,
      (notes) => {
        const next = notes.filter((note) => !targets.has(note.id))
        return next.length === notes.length ? null : next
      },
      scope
    )
    if (!mutation) {
      return settledNoop(owner, scope)
    }
    try {
      await enqueueDiffCommentPersist(set, owner.worktreeId, get, mutation)
      return true
    } catch (err) {
      console.error('Failed to persist diff comments:', err)
      return false
    }
  },

  clearDiffComments: async (owner, options) => {
    if (!readOwnedDiffComments(get(), owner) || backlogFull(owner)) {
      return false
    }
    const worktreeId = owner.worktreeId
    const inScope: FolderNoteScope = {
      matches: (_id, note) => !options?.keepMarkdownNotes || (!!note && !isMarkdownComment(note)),
      holds: 'cleared'
    }
    const result = mutateDiffComments(
      set,
      owner,
      (existing) => {
        const next = options?.keepMarkdownNotes ? existing.filter(isMarkdownComment) : []
        return next.length === existing.length ? null : next
      },
      inScope
    )
    if (!result) {
      return settledNoop(owner, inScope)
    }
    try {
      await enqueueDiffCommentPersist(set, worktreeId, get, result)
      return true
    } catch (err) {
      console.error('Failed to persist diff comments:', err)
      return false
    }
  },

  clearDiffCommentsForFile: async (owner, filePath, options) => {
    if (!readOwnedDiffComments(get(), owner) || backlogFull(owner)) {
      return false
    }
    const worktreeId = owner.worktreeId
    const inScope: FolderNoteScope = {
      matches: (_id, note) =>
        note?.filePath === filePath &&
        !(options?.keepMarkdownNotes === true && isMarkdownComment(note)),
      holds: 'cleared'
    }
    const result = mutateDiffComments(
      set,
      owner,
      (existing) => {
        const next = existing.filter(
          (c) =>
            c.filePath !== filePath || (options?.keepMarkdownNotes === true && isMarkdownComment(c))
        )
        return next.length === existing.length ? null : next
      },
      inScope
    )
    if (!result) {
      return settledNoop(owner, inScope)
    }
    try {
      await enqueueDiffCommentPersist(set, worktreeId, get, result)
      return true
    } catch (err) {
      console.error('Failed to persist diff comments:', err)
      return false
    }
  }
})
