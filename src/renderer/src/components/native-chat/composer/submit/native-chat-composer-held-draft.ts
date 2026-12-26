import { holdNativeChatSend } from '../../session/status/native-chat-held-sends'
import { serializeNativeChatAgentReferences } from '../pickers/native-chat-agent-reference-send'
import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { admitNativeChatPastedText } from '../../paste/native-chat-composer-pasted-text-references'

/** Keeps the draft for the agent's return as the text it would send, its pastes resolved, so clearing the draft loses
 *  nothing. False when the queue can't carry it all (images, a paste still saving): the draft stays as it is. */
export function holdNativeChatComposerDraft(
  scope: string,
  draft: string,
  imageCount: number
): boolean {
  if (imageCount > 0 || !admitNativeChatPastedText(scope, draft, () => {})) {
    return false
  }
  const submitted = readNativeChatComposerDraft(scope)
  holdNativeChatSend(
    scope,
    serializeNativeChatAgentReferences(draft, submitted.document, submitted.pastedTextFiles)
  )
  return true
}
