import type { TerminalSelectionRange } from './terminal-selection-comment-model'
import {
  terminalSelectionCommentRuntime,
  type AnchorTerminalLike
} from './terminal-selection-comment-runtime'
import { terminalSelectionCommentStore } from './terminal-selection-comment-store'

function readLiveDraftLine(paneKey: string): number | null {
  const anchor = terminalSelectionCommentRuntime.readDraftAnchor(paneKey)
  return anchor?.status === 'anchored' ? anchor.line : null
}

/** Closes the active draft, promoting or disposing its live xterm anchor and invalidating stale paste state. */
export function closeSelectionCommentDraftWithAnchor(paneKey: string): void {
  const liveLine = readLiveDraftLine(paneKey)
  const result = terminalSelectionCommentStore.closeDraft(paneKey, liveLine)
  if (!result.hadDraft) {
    return
  }
  if (result.mode === 'create') {
    if (result.preserved) {
      terminalSelectionCommentRuntime.promoteDraftAnchorToComment(paneKey, result.preserved.id)
      terminalSelectionCommentRuntime.clearPastedBatch(paneKey)
    } else {
      terminalSelectionCommentRuntime.disposeDraftAnchor(paneKey)
    }
    return
  }
  if (result.preserved) {
    terminalSelectionCommentRuntime.clearPastedBatch(paneKey)
  }
}

/** Commits the active draft, promoting its live anchor to the saved comment or disposing an empty draft anchor. */
export function commitSelectionCommentDraftWithAnchor(paneKey: string): void {
  const liveLine = readLiveDraftLine(paneKey)
  const result = terminalSelectionCommentStore.commitDraft(paneKey, liveLine)
  if (result.mode === 'create') {
    if (result.saved) {
      terminalSelectionCommentRuntime.promoteDraftAnchorToComment(paneKey, result.saved.id)
      terminalSelectionCommentRuntime.clearPastedBatch(paneKey)
    } else {
      terminalSelectionCommentRuntime.disposeDraftAnchor(paneKey)
    }
    return
  }
  if (result.saved) {
    terminalSelectionCommentRuntime.clearPastedBatch(paneKey)
  }
}

/** Preserves any open draft first, then opens a new create draft and captures a live xterm marker immediately. */
export function openCreateSelectionCommentDraftWithAnchor(args: {
  paneKey: string
  terminal: AnchorTerminalLike
  quote: string
  startLine: number
  endLine: number
  selectionRange: TerminalSelectionRange
}): boolean {
  closeSelectionCommentDraftWithAnchor(args.paneKey)
  const opened = terminalSelectionCommentStore.openCreateDraft(args.paneKey, {
    quote: args.quote,
    startLine: args.startLine,
    endLine: args.endLine,
    selectionRange: args.selectionRange
  })
  if (!opened) {
    return false
  }
  terminalSelectionCommentRuntime.captureDraftAnchor(args.paneKey, args.terminal, opened.startLine)
  return true
}

/** Preserves any open draft first, then opens edit mode for an existing pending comment. */
export function openEditSelectionCommentDraftWithAnchor(
  paneKey: string,
  commentId: string
): boolean {
  const existing = terminalSelectionCommentStore.getDraft(paneKey)
  if (existing?.mode === 'edit' && existing.commentId === commentId) {
    return true
  }
  closeSelectionCommentDraftWithAnchor(paneKey)
  return terminalSelectionCommentStore.openEditDraft(paneKey, commentId) !== null
}
