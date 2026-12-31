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
import type { RuntimeBotsPart } from '../../../../agent-session/runtime-bots-part'
import type { RuntimeAutomationCommands } from '../../../../integrations/automations/runtime-automation-commands'
import type { RuntimeOrchestrationPart } from '../../../../orchestration/runtime-orchestration-part'
import { readAgentSessionRecordStore } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabPlaceCheck } from '../../../../orchestration/mailbox/routing/structured-session-mail-address'
import { defineMethod } from '../../../core'
import { botChatMailReach } from '../chats/chat-reach'
import { resolveItem } from './write-support'

type RunStartedChatSources = {
  parts: {
    commands: { automations: Pick<RuntimeAutomationCommands, 'listRuns' | 'show'> }
    bots: Pick<RuntimeBotsPart, 'botItems'>
    orchestration: Pick<RuntimeOrchestrationPart, 'getExistingOrchestrationDb'>
  }
}

/** Waits also run in chats they did not start. */
function automationRunStartedChat(runtime: RunStartedChatSources, chatId: string): boolean {
  const acts = runtime.parts.orchestration.getExistingOrchestrationDb()?.botConversationActsFor
  if (acts?.getBotConversationActsFor(chatId)?.automationId) {
    return true
  }
  // Older chats have no recorded automation.
  return runtime.parts.commands.automations.listRuns().some((run) => {
    if (
      !run.chatSessionId ||
      runtime.parts.bots.botItems.chatRootOf(run.chatSessionId) !== chatId
    ) {
      return false
    }
    try {
      return runtime.parts.commands.automations.show(run.automationId).bot?.runsIn === 'new'
    } catch {
      return false
    }
  })
}

function isTablessAutomationRunSibling(
  runtime: RunStartedChatSources,
  bot: Bot,
  chatId: string,
  liveSessionId: string
): boolean {
  const store = readAgentSessionRecordStore()
  if (!store || sessionTabPlaceCheck(store)(liveSessionId) === 'tab') {
    return false
  }
  const { chatRootOf } = runtime.parts.bots.botItems
  return (
    runtime.parts.bots.botItems.chatSource(bot, chatId, chatRootOf, null).kind === 'automation' &&
    automationRunStartedChat(runtime, chatId)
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
  for (const id of [chats.sibling, chats.chatId, botHome(bot, 'owner')]) {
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
        id === chats.sibling &&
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
    runtime.parts.bots.records.assertEnabled()
    const store = runtime.parts.bots.botItems.store()
    if (params.answerForBot) {
      const chats = await store.get(params.item, params.answerForBot)
      const bot = runtime.parts.bots.records
        .list()
        .find((entry) => entry.id === params.answerForBot)
      return bot && chats?.sibling !== undefined
        ? { answerSessionId: await botItemAnswerSession(runtime, bot, chats) }
        : {}
    }
    const item = await resolveItem(store, params.item, undefined, () => true)
    const bot = runtime.parts.bots.records.list().find((entry) => entry.id === item.ownerBotId)
    return { sessionId: bot ? await botItemChatOpenTarget(runtime, bot, item) : item.chatId }
  }
})
