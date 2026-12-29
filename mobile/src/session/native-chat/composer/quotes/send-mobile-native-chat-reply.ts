import {
  classifyNativeChatSend,
  type SlashCommandSuggestion
} from '../../../../../../src/shared/native-chat/input/commands/native-chat-slash-commands'
import { getNativeChatAgentProfile } from '../../../../../../src/shared/native-chat/input/commands/native-chat-agent-profiles'
import { isStructuredAgentSessionHostCommand } from '../../../../../../src/shared/agent-session/view/structured-agent-session-composer'
import {
  nativeChatReplyQuoteOf,
  nativeChatSendCarriesReply,
  withNativeChatReplyContext
} from '../../../../../../src/shared/native-chat/input/quotes/native-chat-reply-quote'
import { readMobileNativeChatBoxQuestion } from '../drafts/mobile-native-chat-draft-table'
import { readMobileNativeChatSkillOrigin } from '../drafts/mobile-native-chat-draft-store'
import { prepareMobileStructuredSendBody } from '../delivery/mobile-structured-send-body'
import type { MobileNativeChatComposerProps as Composer } from '../mobile-native-chat-composer-props'

export function mobileNativeChatSendWithReply(
  send: Composer['onSend'],
  reply: Composer['reply'],
  commands: readonly SlashCommandSuggestion[],
  facts: {
    agent: string | null
    sendSurfaceId: string
    structured: Composer['structured']
    sessionOptions: Composer['sessionOptions']
    attachments: NonNullable<Composer['attachments']>
    attachmentCount: number
  }
): Composer['onSend'] {
  if (!reply) {
    return send
  }
  const { agent, sendSurfaceId, structured, sessionOptions, attachmentCount } = facts
  return async (draft, intent) => {
    const classification = classifyNativeChatSend(
      draft,
      commands,
      readMobileNativeChatSkillOrigin(sendSurfaceId),
      getNativeChatAgentProfile(agent)?.skillPrefix ?? null
    )
    if (
      readMobileNativeChatBoxQuestion(sendSurfaceId) !== null ||
      intent?.goal ||
      classification === 'command' ||
      (!structured && !nativeChatSendCarriesReply(classification, attachmentCount)) ||
      (structured &&
        isStructuredAgentSessionHostCommand(
          draft,
          structured.threadGoal != null,
          agent ?? undefined,
          sessionOptions?.controller.snapshot ?? [],
          structured.mcpPanel != null
        ))
    ) {
      return intent ? send(draft, intent) : send(draft)
    }
    // An edit or an unconfirmed hand-back may already contain its previous reply.
    const text = withNativeChatReplyContext(
      nativeChatReplyQuoteOf(draft)?.rest ?? draft,
      reply.target,
      agent ?? ''
    )
    // Check before either the offline queue or the bridge takes ownership of the draft.
    if (structured) {
      const files = structured.files.flatMap(({ path }) =>
        path === null ? [] : [{ kind: 'file' as const, path }]
      )
      const prepared = prepareMobileStructuredSendBody(text, [...facts.attachments, ...files], [])
      if (!prepared.ok && prepared.reason === 'too-large') {
        structured.onCommandNotice?.(prepared.error)
        return false
      }
    }
    const accepted = await send(text, {
      ...intent,
      originalReplyDraft: draft,
      replySourceMessageId: reply.target.messageId,
      onReplyHandBack: reply.clear
    })
    if (accepted) {
      reply.clear()
    }
    return accepted
  }
}
