import {
  appendToNativeChatComposerDraft,
  readNativeChatComposerDraft
} from './native-chat-composer-draft-store'
import { deleteNativeChatComposerDraft } from './native-chat-composer-draft-removal'
import {
  terminalLeafMovePaneKeys,
  type TerminalLeafMoveRequest
} from '../../../../../shared/workspace-layout/terminal-topology/terminal-leaf-move'
import {
  hydrateNativeChatComposerDrafts,
  installMovedPaneDraft
} from './native-chat-composer-draft-load'
import { persistNativeChatComposerDraft } from './native-chat-composer-draft-persistence'
import {
  rememberPaneDraftMove,
  preparePaneDraftMove,
  pendingPaneDraftMoves,
  forgetPaneDraftMove
} from './native-chat-pane-draft-moves'
import {
  deferredRemovals,
  installNativeChatDraftRecord,
  load,
  notifyScope,
  reconcileRestoredImageChecks,
  records,
  type NativeChatDraftPosition
} from './native-chat-composer-draft-memory'
import type {
  NativeChatComposerDraft,
  NativeChatComposerDraftOwner
} from './native-chat-composer-draft-storage'
import {
  moveNativeChatPendingAttachments,
  nativeChatPendingAttachmentSnapshot
} from '../attachments/chips/native-chat-pending-attachment-cache'
import {
  clearNativeChatReplyTarget,
  readNativeChatReplyTarget,
  setNativeChatReplyTarget
} from '../composer/reply/native-chat-reply-target'
import { moveDictationDraft } from '../../dictation/dictation-composer-registry'
import { nativeChatPastedTextOperations } from '../paste/native-chat-pasted-text-reference'
import {
  hasNativeChatStagedFiles,
  moveNativeChatStagedFiles,
  reconcileNativeChatStagedDraft
} from './native-chat-draft-attachment-staging'

function hasDraftOrAttachments(scope: string): boolean {
  return (
    records.has(scope) ||
    hasNativeChatStagedFiles(scope) ||
    nativeChatPendingAttachmentSnapshot(scope).length > 0
  )
}

/** An ordinary shell can move during startup. Any saved draft follows once the read finishes. */
export function canMoveNativeChatPaneDraft(scope: string, showingChat: boolean): boolean {
  return (
    (load.hydrated && !load.gaveUp) ||
    (!showingChat && !hasDraftOrAttachments(scope) && !readNativeChatReplyTarget(scope))
  )
}

/** A renderer can go away after main commits but before the frame or command reply arrives. */
export function trackPaneDraftMove(
  from: string,
  worktreeId: string,
  ptyId?: string
): (() => void) | undefined {
  if (!ptyId || (load.hydrated && !load.gaveUp && !records.has(from))) {
    return
  }
  preparePaneDraftMove(from, worktreeId, ptyId)
  return () => {
    if (!pendingPaneDraftMoves().has(from)) {
      forgetPaneDraftMove(from)
    }
  }
}

function movePendingInput(from: string, to: string): void {
  moveNativeChatStagedFiles(from, to)
  if (nativeChatPendingAttachmentSnapshot(from).length) {
    moveNativeChatPendingAttachments(from, to)
  }
  moveDictationDraft(from, to)
  for (const operation of nativeChatPastedTextOperations.values()) {
    if (operation.scopeKey === from) {
      operation.scopeKey = to
    }
  }
}

export function moveNativeChatPaneDraft(move: TerminalLeafMoveRequest): void {
  const { from, to } = terminalLeafMovePaneKeys(move)
  if (from === to) {
    return
  }
  const awaitingDraft = !load.hydrated || load.gaveUp
  const draft = records.get(from)
  if (awaitingDraft || draft) {
    preparePaneDraftMove(from, move.worktreeId, move.ptyId, to)
    rememberPaneDraftMove(from, to)
  }
  if (awaitingDraft) {
    void hydrateNativeChatComposerDrafts()
  }
  const reply = readNativeChatReplyTarget(from)
  if (reply) {
    setNativeChatReplyTarget(to, reply)
    clearNativeChatReplyTarget(from, reply.id)
  }
  movePendingInput(from, to)
  if (!draft) {
    return
  }
  // Partial early appends replay over the unread source when the load lands.
  installNativeChatDraftRecord(from)
  reconcileRestoredImageChecks(from, [])
  if (load.hydrated || load.editedBeforeLoad.has(from)) {
    installMovedPaneDraft(from, to, draft)
    persistNativeChatComposerDraft(to, 'immediate')
  }
  notifyScope(from)
}

/** Transfer the live draft synchronously; storage acknowledgement only governs source cleanup. */
export function moveNativeChatComposerDraft(
  sourceScope: string,
  destinationScope: string,
  owner?: NativeChatComposerDraftOwner,
  position?: (draft: NativeChatComposerDraft) => NativeChatDraftPosition
): void {
  if (sourceScope === destinationScope) {
    return
  }
  const source = readNativeChatComposerDraft(sourceScope)
  movePendingInput(sourceScope, destinationScope)
  if (source.text !== '' || source.images.length > 0) {
    const durable = appendToNativeChatComposerDraft(destinationScope, source, owner, position)
    const destination = records.get(destinationScope)
    if (!durable && destination) {
      deferredRemovals.set(sourceScope, { destinationScope, savedAt: destination.savedAt })
    }
  }
  reconcileNativeChatStagedDraft(destinationScope, records.get(destinationScope))
  deleteNativeChatComposerDraft(sourceScope)
}
