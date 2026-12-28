import { withConversationReferenceInstructions } from '#shared/conversation-reference'
import { isConversationReferencePending } from '@/store/native-chat/drafts/native-chat-pending-conversation-references'
import { sendMessageToAgent } from '@/lib/agent-session/messaging/agent-message-send'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { nativeChatPendingAttachmentSnapshot } from '@/store/native-chat/attachments/native-chat-pending-attachment-cache'
import { captureNativeChatComposerSubmission } from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import type { NativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import {
  clearNativeChatComposerDraftIfUnchanged,
  finishNativeChatComposerSubmission,
  readNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { nativeChatPastedTextAdmission } from '../../paste/native-chat-composer-pasted-text-references'
import { emitNativeChatMessageSent } from '@/lib/agent-session/telemetry/native-chat-telemetry'
import { promptSkillRefs } from '../editor/native-chat-prompt-document'
import { readNativeChatReplyTarget } from '@/store/native-chat/replies/native-chat-reply-target'
import type { NativeChatStructuredComposerTransport } from './native-chat-structured-composer-transport'

/** Commands, mentions, files, skills and agent picks need the chat's own composer to send. */
function isPlainMessage(draft: NativeChatComposerDraft): boolean {
  const text = draft.text.trim()
  return (
    text !== '' &&
    !/^[/$]|@/.test(text) &&
    draft.images.length === 0 &&
    !draft.pastedTextFiles &&
    !draft.targetSelection &&
    promptSkillRefs(draft.document).length === 0
  )
}

/** Sends the draft of a chat its composer no longer shows. False means the words are still its draft. */
export async function sendUnshownChatDraft(
  agent: AgentType,
  {
    sessionId,
    worktreeId,
    runtime
  }: Pick<NativeChatStructuredComposerTransport, 'sessionId' | 'worktreeId' | 'runtime'>
): Promise<boolean> {
  if (!worktreeId) {
    return false
  }
  const scope = structuredAgentSessionDraftScopeKey(sessionId)
  const draft = readNativeChatComposerDraft(scope)
  if (
    isConversationReferencePending(scope) ||
    !isPlainMessage(draft) ||
    nativeChatPendingAttachmentSnapshot(scope).length > 0 ||
    nativeChatPastedTextAdmission(scope) !== null ||
    readNativeChatReplyTarget(scope)
  ) {
    return false
  }
  const submission = captureNativeChatComposerSubmission(scope)
  // Cleared before the send, so Enter back in that chat can't send it twice.
  clearNativeChatComposerDraftIfUnchanged(scope, draft)
  const { status } = await sendMessageToAgent({
    worktreeId,
    target: { kind: 'structured-session', sessionId },
    prompt: withConversationReferenceInstructions(draft.text)
  }).catch(() => ({ status: 'not-writable' }))
  // An unconfirmed send keeps its own row in the chat.
  const taken = status === 'sent' || status === 'unconfirmed'
  finishNativeChatComposerSubmission(scope, submission, !taken)
  if (taken) {
    emitNativeChatMessageSent({ agent, runtime })
  }
  return taken
}
