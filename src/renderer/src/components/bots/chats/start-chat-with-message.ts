import { selectStartPageShown } from '@/store/slices/ui/start-page-state'
import { sendStructuredAgentSessionMessage } from '@/lib/agent-session/messaging/structured-delivery/structured-agent-session-message-sender'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { type ChatOpenIntent, watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { translate } from '@/i18n/i18n'
import { startBotSession } from '@/lib/bot-catalog'
import { startBotGroupThread } from '@/lib/bot-group-catalog'
import { botTarget, callBotRpc } from '@/lib/bot-hosts'
import { useAppStore } from '@/store'
import type { StructuredAgentSessionAttachment } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import type { Bot } from '#shared/bot-types'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { recordBotChatInteraction } from './bot-chat-interaction-recency'
import { openBotChatTab } from './bot-session-open'

const ALWAYS_IN_FRONT = (): boolean => true

/** A new chat with the bot, opened with the first message in it. Throws only while nothing was said;
 *  `onSaid` runs once it was, before the chat opens. Nothing opens once `isInFront` says the user left. */
export async function startBotChatWithMessage(
  bot: Bot,
  {
    text,
    attachments,
    newChatId
  }: { text: string; attachments: readonly StructuredAgentSessionAttachment[]; newChatId?: string },
  onSaid: () => void,
  isInFront: () => boolean = ALWAYS_IN_FRONT
): Promise<void> {
  let intent: ChatOpenIntent | undefined
  if (isInFront()) {
    cancelPendingBotThreadOpen()
    intent = watchChatOpenIntent()
  }
  try {
    const sending = text.trim() !== '' || attachments.length > 0
    const sessionId = await startBotSession(
      bot,
      sending ? { newChatId: newChatId ?? createNonSecureContextUuid() } : {}
    )
    if (sending) {
      const outcome = await sendStructuredAgentSessionMessage({
        sessionId,
        target: botTarget(bot),
        text,
        attachments,
        callerKeepsText: true
      })?.outcome
      // An unconfirmed message may have arrived: its chat shows it, where a retry could say it twice.
      if (outcome !== 'recorded' && outcome !== 'unconfirmed') {
        throw new Error(
          translate('startPage.notSaid', "Couldn't reach {{name}}. Try again.", { name: bot.name })
        )
      }
      recordBotChatInteraction(bot)
    }
    if (!intent || !isInFront()) {
      onSaid()
      return
    }
    intent.navigate(onSaid)
    await openBotChatTab(bot, sessionId, intent).catch(() => false)
  } finally {
    intent?.stop()
  }
}

/** The same for a group: a new thread in it, opened with the first post. */
export async function startBotGroupChatWithMessage(
  group: BotGroup,
  text: string,
  onSaid: () => void,
  isInFront: () => boolean = ALWAYS_IN_FRONT
): Promise<void> {
  let said = false
  let opens = isInFront()
  try {
    await startBotGroupThread(
      group,
      async (saved, threadId, navigate) => {
        if (text.trim()) {
          await callBotRpc(saved, 'bots.groups.send', {
            groupId: saved.id,
            threadId,
            revision: saved.revision,
            messageId: createNonSecureContextUuid(),
            followUps: useAppStore.getState().settings?.botFollowUps ?? 'steer',
            text
          })
        }
        said = true
        opens = isInFront()
        navigate(onSaid)
      },
      () => opens && (!said || !selectStartPageShown(useAppStore.getState()))
    )
  } catch (error) {
    if (!said) {
      throw error
    }
    console.error(error)
  }
}
