import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { formatAgentTypeLabel } from '../../../../../../shared/agent-status/presentation/agent-type-label'
import { withNativeChatReplyContext } from '@/store/native-chat/replies/native-chat-reply-quote'
import type { NativeChatReplyTarget } from '@/store/native-chat/replies/native-chat-reply-target'
import type { NativeChatStructuredComposerTransport } from './native-chat-structured-composer-transport'

/** The text a send carries for the picked reply, and that reply when this send uses it. */
export function addressNativeChatReply(
  transport: Pick<NativeChatStructuredComposerTransport, 'addressReply'>,
  send: {
    text: string
    target: NativeChatReplyTarget | null
    /** The typed text is a listed command, which carries no quote. */
    command: boolean
    hasAttachments: boolean
    agent: AgentType
  }
): { text: string; reply: NativeChatReplyTarget | null } | { error: string } {
  const { text, target } = send
  if (!target) {
    return { text, reply: null }
  }
  const body = transport.addressReply?.(text, target.groupBotId) ?? { text }
  if ('error' in body) {
    return body
  }
  // A group's command goes to the replied-to member as a command; a quote would make it words.
  if (body.command && !send.hasAttachments) {
    return { text: body.text, reply: target }
  }
  return send.command
    ? { text, reply: null }
    : {
        text: withNativeChatReplyContext(body.text, target, formatAgentTypeLabel(send.agent)),
        reply: target
      }
}
