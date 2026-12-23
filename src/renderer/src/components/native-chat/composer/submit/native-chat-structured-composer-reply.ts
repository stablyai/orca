import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { formatAgentTypeLabel } from '../../../../../../shared/agent-status/presentation/agent-type-label'
import { withNativeChatReplyContext } from '../reply/native-chat-reply-quote'
import { readNativeChatSendReplyTarget } from '../reply/native-chat-reply-target'
import type { NativeChatReplyTarget } from '../reply/native-chat-reply-target'
import type { NativeChatStructuredComposerTransport } from './native-chat-structured-composer-transport'

/** The text a send carries for the picked reply, and that reply when this send uses it. */
export function addressNativeChatReply(
  transport: Pick<NativeChatStructuredComposerTransport, 'addressReply' | 'automationCleared'>,
  send: {
    text: string
    /** Draft scope holding the picked reply; null when this send carries none (picked mode skill). */
    scopeKey: string | null
    /** The typed text is a listed command, which carries no quote. */
    command: boolean
    hasAttachments: boolean
    agent: AgentType
  }
): { text: string; reply: NativeChatReplyTarget | null } | { error: string } {
  const { text } = send
  const target = send.scopeKey
    ? readNativeChatSendReplyTarget(send.scopeKey, transport.automationCleared)
    : null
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
