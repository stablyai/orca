import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import {
  normalizeSelectedQuote,
  normalizeSelectionRange,
  type TerminalSelectionComment,
  type TerminalSelectionCommentDraft,
  type TerminalSelectionRange
} from './terminal-selection-comment-model'
import type { SubmittedCommentVersion } from './terminal-selection-comment-runtime'

const EMPTY_COMMENTS: readonly TerminalSelectionComment[] = Object.freeze([])

type StoreOptions = {
  now?: () => number
  createId?: () => string
}

type OpenCreateDraftInput = {
  quote: string
  startLine: number
  endLine: number
  selectionRange: TerminalSelectionRange
}

type TerminalSelectionCommentStoreSnapshot = {
  comments: readonly TerminalSelectionComment[]
  draft: TerminalSelectionCommentDraft | null
}

type StoreInternals = {
  now: () => number
  createId: () => string
  commentsByTerminal: Map<string, readonly TerminalSelectionComment[]>
  draftByTerminal: Map<string, TerminalSelectionCommentDraft>
  snapshotByTerminal: Map<string, TerminalSelectionCommentStoreSnapshot>
  listenersByTerminal: Map<string, Set<() => void>>
}

const EMPTY_SNAPSHOT: TerminalSelectionCommentStoreSnapshot = Object.freeze({
  comments: EMPTY_COMMENTS,
  draft: null
})

function emitTerminalChange(state: StoreInternals, terminalId: string): void {
  const comments = state.commentsByTerminal.get(terminalId) ?? EMPTY_COMMENTS
  const draft = state.draftByTerminal.get(terminalId) ?? null
  if (comments.length === 0 && draft === null) {
    state.snapshotByTerminal.delete(terminalId)
  } else {
    state.snapshotByTerminal.set(terminalId, { comments, draft })
  }
  const listeners = state.listenersByTerminal.get(terminalId)
  if (!listeners) {
    return
  }
  for (const listener of Array.from(listeners)) {
    listener()
  }
}

function saveDraftInState(
  state: StoreInternals,
  terminalId: string,
  resolvedStartLine?: number | null
): { saved: TerminalSelectionComment | null; mode: 'create' | 'edit' | null } {
  const draft = state.draftByTerminal.get(terminalId)
  if (!draft) {
    return { saved: null, mode: null }
  }
  const trimmed = draft.text.replace(/\r\n?/g, '\n').trim()
  state.draftByTerminal.delete(terminalId)
  const current = state.commentsByTerminal.get(terminalId) ?? EMPTY_COMMENTS

  if (draft.mode === 'create') {
    if (!trimmed) {
      emitTerminalChange(state, terminalId)
      return { saved: null, mode: 'create' }
    }
    const timestamp = state.now()
    const lineDelta =
      typeof resolvedStartLine === 'number' ? resolvedStartLine - draft.startLine : 0
    const startLine = Math.max(0, draft.startLine + lineDelta)
    const endLine = Math.max(startLine, draft.endLine + lineDelta)
    const created: TerminalSelectionComment = {
      id: state.createId(),
      quote: draft.quote,
      comment: trimmed,
      startLine,
      endLine,
      createdAt: timestamp,
      updatedAt: timestamp
    }
    state.commentsByTerminal.set(terminalId, [...current, created])
    emitTerminalChange(state, terminalId)
    return { saved: created, mode: 'create' }
  }

  const index = current.findIndex((item) => item.id === draft.commentId)
  if (index === -1) {
    emitTerminalChange(state, terminalId)
    return { saved: null, mode: 'edit' }
  }
  const existing = current[index]
  // Closing or committing an emptied edit preserves the existing comment; deletion uses its own control.
  if (!trimmed || trimmed === existing.comment) {
    emitTerminalChange(state, terminalId)
    return { saved: existing, mode: 'edit' }
  }
  const updated: TerminalSelectionComment = {
    ...existing,
    comment: trimmed,
    updatedAt: state.now()
  }
  const next = current.slice()
  next[index] = updated
  state.commentsByTerminal.set(terminalId, next)
  emitTerminalChange(state, terminalId)
  return { saved: updated, mode: 'edit' }
}

function openCreateDraftInState(
  state: StoreInternals,
  terminalId: string,
  input: OpenCreateDraftInput
): TerminalSelectionCommentDraft | null {
  const normalizedQuote = normalizeSelectedQuote(input.quote)
  if (!normalizedQuote) {
    return null
  }
  if (state.draftByTerminal.has(terminalId)) {
    saveDraftInState(state, terminalId)
  }
  const draft: TerminalSelectionCommentDraft = {
    mode: 'create',
    quote: normalizedQuote,
    startLine: Math.min(input.startLine, input.endLine),
    endLine: Math.max(input.startLine, input.endLine),
    selectionRange: normalizeSelectionRange(input.selectionRange),
    text: ''
  }
  state.draftByTerminal.set(terminalId, draft)
  emitTerminalChange(state, terminalId)
  return draft
}

function openEditDraftInState(
  state: StoreInternals,
  terminalId: string,
  commentId: string
): TerminalSelectionCommentDraft | null {
  const existingDraft = state.draftByTerminal.get(terminalId)
  if (existingDraft?.mode === 'edit' && existingDraft.commentId === commentId) {
    return existingDraft
  }
  if (existingDraft) {
    saveDraftInState(state, terminalId)
  }
  const target = (state.commentsByTerminal.get(terminalId) ?? EMPTY_COMMENTS).find(
    (item) => item.id === commentId
  )
  if (!target) {
    return null
  }
  const draft: TerminalSelectionCommentDraft = {
    mode: 'edit',
    commentId: target.id,
    quote: target.quote,
    startLine: target.startLine,
    endLine: target.endLine,
    selectionRange: null,
    text: target.comment
  }
  state.draftByTerminal.set(terminalId, draft)
  emitTerminalChange(state, terminalId)
  return draft
}

function deleteCommentInState(
  state: StoreInternals,
  terminalId: string,
  commentId: string
): boolean {
  const current = state.commentsByTerminal.get(terminalId) ?? EMPTY_COMMENTS
  const next = current.filter((item) => item.id !== commentId)
  if (next.length === current.length) {
    return false
  }
  if (next.length === 0) {
    state.commentsByTerminal.delete(terminalId)
  } else {
    state.commentsByTerminal.set(terminalId, next)
  }
  const activeDraft = state.draftByTerminal.get(terminalId)
  if (activeDraft?.mode === 'edit' && activeDraft.commentId === commentId) {
    state.draftByTerminal.delete(terminalId)
  }
  emitTerminalChange(state, terminalId)
  return true
}

function removeSubmittedCommentsInState(
  state: StoreInternals,
  terminalId: string,
  submitted: readonly SubmittedCommentVersion[]
): readonly TerminalSelectionComment[] {
  const current = state.commentsByTerminal.get(terminalId) ?? EMPTY_COMMENTS
  if (current.length === 0 || submitted.length === 0) {
    return EMPTY_COMMENTS
  }
  const submittedUpdatedAtById = new Map<string, number>()
  for (const version of submitted) {
    submittedUpdatedAtById.set(version.id, version.updatedAt)
  }
  const removed: TerminalSelectionComment[] = []
  const remaining: TerminalSelectionComment[] = []
  for (const item of current) {
    const submittedUpdatedAt = submittedUpdatedAtById.get(item.id)
    if (submittedUpdatedAt !== undefined && submittedUpdatedAt === item.updatedAt) {
      removed.push(item)
    } else {
      remaining.push(item)
    }
  }
  if (removed.length === 0) {
    return EMPTY_COMMENTS
  }
  if (remaining.length === 0) {
    state.commentsByTerminal.delete(terminalId)
  } else {
    state.commentsByTerminal.set(terminalId, remaining)
  }
  const activeDraft = state.draftByTerminal.get(terminalId)
  if (activeDraft?.mode === 'edit' && removed.some((item) => item.id === activeDraft.commentId)) {
    state.draftByTerminal.delete(terminalId)
  }
  emitTerminalChange(state, terminalId)
  return removed
}

export function createTerminalSelectionCommentStore(options?: StoreOptions) {
  const state: StoreInternals = {
    now: options?.now ?? (() => Date.now()),
    createId: options?.createId ?? createNonSecureContextUuid,
    commentsByTerminal: new Map(),
    draftByTerminal: new Map(),
    snapshotByTerminal: new Map(),
    listenersByTerminal: new Map()
  }

  return {
    getComments: (terminalId: string): readonly TerminalSelectionComment[] =>
      state.commentsByTerminal.get(terminalId) ?? EMPTY_COMMENTS,
    getDraft: (terminalId: string): TerminalSelectionCommentDraft | null =>
      state.draftByTerminal.get(terminalId) ?? null,
    getSnapshot: (terminalId: string): TerminalSelectionCommentStoreSnapshot =>
      state.snapshotByTerminal.get(terminalId) ?? EMPTY_SNAPSHOT,
    subscribe: (terminalId: string, listener: () => void): (() => void) => {
      let listeners = state.listenersByTerminal.get(terminalId)
      if (!listeners) {
        listeners = new Set()
        state.listenersByTerminal.set(terminalId, listeners)
      }
      listeners.add(listener)
      return () => {
        const current = state.listenersByTerminal.get(terminalId)
        if (!current) {
          return
        }
        current.delete(listener)
        if (current.size === 0) {
          state.listenersByTerminal.delete(terminalId)
        }
      }
    },
    openCreateDraft: (terminalId: string, input: OpenCreateDraftInput) =>
      openCreateDraftInState(state, terminalId, input),
    openEditDraft: (terminalId: string, commentId: string) =>
      openEditDraftInState(state, terminalId, commentId),
    updateDraftText: (terminalId: string, text: string): void => {
      const draft = state.draftByTerminal.get(terminalId)
      if (!draft || draft.text === text) {
        return
      }
      state.draftByTerminal.set(terminalId, { ...draft, text })
      emitTerminalChange(state, terminalId)
    },
    commitDraft: (terminalId: string, resolvedStartLine?: number | null) =>
      saveDraftInState(state, terminalId, resolvedStartLine),
    closeDraft: (terminalId: string, resolvedStartLine?: number | null) => {
      if (!state.draftByTerminal.has(terminalId)) {
        return { preserved: null, hadDraft: false, mode: null }
      }
      const { saved, mode } = saveDraftInState(state, terminalId, resolvedStartLine)
      return { preserved: saved, hadDraft: true, mode }
    },
    discardCreateDraft: (terminalId: string): boolean => {
      const draft = state.draftByTerminal.get(terminalId)
      if (!draft || draft.mode !== 'create') {
        return false
      }
      state.draftByTerminal.delete(terminalId)
      emitTerminalChange(state, terminalId)
      return true
    },
    deleteComment: (terminalId: string, commentId: string) =>
      deleteCommentInState(state, terminalId, commentId),
    removeSubmittedComments: (terminalId: string, submitted: readonly SubmittedCommentVersion[]) =>
      removeSubmittedCommentsInState(state, terminalId, submitted),
    disposeTerminal: (terminalId: string): void => {
      const hadState =
        state.commentsByTerminal.has(terminalId) || state.draftByTerminal.has(terminalId)
      state.commentsByTerminal.delete(terminalId)
      state.draftByTerminal.delete(terminalId)
      state.snapshotByTerminal.delete(terminalId)
      if (hadState) {
        emitTerminalChange(state, terminalId)
      }
      state.listenersByTerminal.delete(terminalId)
    }
  }
}

export const terminalSelectionCommentStore = createTerminalSelectionCommentStore()
