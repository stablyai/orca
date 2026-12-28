import type { Bot } from '#shared/bot-types'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { botHome } from '#shared/bots/chats/bot-home-of'
import {
  BotItemChatOpenTarget,
  type BotItemChatOpenTargetResult
} from '#shared/rpc-contract/bots-items-params'
import { botHomeOfChat } from '../../../../../bots/access/bot-conversation-acts-for'
import { botItemChatOpenTarget } from '../../../../../bots/chats/bot-mail-chat'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { readAgentSessionRecordStore } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabPlaceCheck } from '../../../../orchestration/mailbox/routing/structured-session-mail-address'
import { defineMethod } from '../../../core'
import { botChatMailReach } from '../chats/chat-reach'
import { resolveItem } from './write-support'

function isTablessAutomationRunSibling(
  runtime: Pick<OrcaRuntimeService, 'botItems'>,
  bot: Bot,
  chatId: string,
  liveSessionId: string
): boolean {
  const store = readAgentSessionRecordStore()
  if (!store || sessionTabPlaceCheck(store)(liveSessionId) === 'tab') {
    return false
  }
  const { botItems } = runtime
  return (
    botItems.chatSource(bot, chatId, (entry) => botItems.chatRootOf(entry), null).kind ===
    'automation'
  )
}

/** Follow the answer route without creating a Home or guessing when a chat is unavailable. */
async function botItemAnswerSession(
  runtime: OrcaRuntimeService,
  bot: Bot,
  chats: { chatId: string; sibling?: string | null }
): Promise<string | undefined> {
  if (isBotGroupMemberSession(chats.chatId)) {
    return undefined
  }
  for (const [index, id] of [chats.sibling, chats.chatId, botHome(bot, 'owner')].entries()) {
    if (!id) {
      continue
    }
    if (isBotGroupMemberSession(id) || botHomeOfChat(runtime, bot, id) !== 'owner') {
      return undefined
    }
    const reach = await botChatMailReach(runtime, bot, id)
    if (reach.kind !== 'closed') {
      if (
        reach.kind === 'reachable' &&
        index === 0 &&
        isTablessAutomationRunSibling(runtime, bot, id, reach.sessionId)
      ) {
        return undefined
      }
      return reach.kind === 'reachable' ? reach.sessionId : undefined
    }
  }
  return undefined
}

export const CHAT_OPEN_TARGET = defineMethod({
  name: 'bots.items.chatOpenTarget',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: BotItemChatOpenTarget,
  handler: async (params, { runtime }): Promise<BotItemChatOpenTargetResult> => {
    runtime.bots.assertEnabled()
    const store = runtime.botItems.store()
    if (params.answerForBot) {
      const chats = await store.get(params.item, params.answerForBot)
      const bot = runtime.bots.list().find((entry) => entry.id === params.answerForBot)
      return bot && chats?.sibling !== undefined
        ? { answerSessionId: await botItemAnswerSession(runtime, bot, chats) }
        : {}
    }
    const item = await resolveItem(store, params.item)
    const bot = runtime.bots.list().find((entry) => entry.id === item.ownerBotId)
    return { sessionId: bot ? await botItemChatOpenTarget(runtime, bot, item) : item.chatId }
  }
})
