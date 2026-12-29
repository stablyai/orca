import { holdNativeChatSend } from '../../session/status/native-chat-held-sends'
import { serializeNativeChatAgentReferences } from '../pickers/native-chat-agent-reference-send'
import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { admitNativeChatPastedText } from '../../paste/native-chat-composer-pasted-text-references'
import {
  readNativeChatReplyTarget,
  settleNativeChatReplySend
} from '@/store/native-chat/replies/native-chat-reply-target'
import { withNativeChatReplyContext } from '@/store/native-chat/replies/native-chat-reply-quote'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { isSlashCommandDraft } from '#shared/native-chat/input/commands/native-chat-slash-commands'

/** Keeps the draft for the agent's return as the text it would send, its pastes resolved, so clearing the draft loses
 *  nothing. False when the queue can't carry it as a message (empty, a slash command, images, a paste still saving):
 *  the draft stays as it is. */
export function holdNativeChatComposerDraft(
  scope: string,
  draft: string,
  imageCount: number,
  agent: AgentType | undefined
): boolean {
  if (
    draft.trim() === '' ||
    isSlashCommandDraft(draft) ||
    imageCount > 0 ||
    !admitNativeChatPastedText(scope, draft, () => {})
  ) {
    return false
  }
  const submitted = readNativeChatComposerDraft(scope)
  const text = serializeNativeChatAgentReferences(
    draft,
    submitted.document,
    submitted.pastedTextFiles
  )
  // The held text is resent as-is, so it carries the selected reply's quote.
  const reply = readNativeChatReplyTarget(scope)
  holdNativeChatSend(scope, withNativeChatReplyContext(text, reply, formatAgentTypeLabel(agent)))
  settleNativeChatReplySend(scope, reply?.id)
  return true
}
