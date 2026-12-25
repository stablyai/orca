// Names a bot's chat by the automation recorded when its run started it, for chats no saved run names.
import type { Automation } from '../../shared/automations/automation-definition'
import type { BotChatOrigin } from '../../shared/bots/bot-chat-tree'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { BotChatInputs } from './bot-chat-tree-base'
import type { BotChatTreeIndex } from './bot-chat-tree-index'

export type BotChatOriginOf = { origin: BotChatOrigin; label?: string; title?: string }

const UNNAMED_AUTOMATION: BotChatOriginOf = { origin: 'automation' }

export function automationChatOrigin({ name }: Automation): BotChatOriginOf {
  return { origin: 'automation', label: name, title: name }
}

/** By automation id, for chats no saved run names; a one-time wait is deleted with its run, so it names none. */
export function automationOriginsWithoutRuns(
  automationById: ReadonlyMap<string, Automation>
): Map<string, BotChatOriginOf> {
  return new Map(
    [...automationById.values()].flatMap((automation) =>
      automation.once ? [] : [[automation.id, automationChatOrigin(automation)] as const]
    )
  )
}

/** The recorded origin of each chat (by /clear root) a run started that no saved run or link names;
 *  a Home Chat is never a run's. */
export function recordedAutomationChatOrigins(
  db: OrchestrationDb,
  named: {
    homeRoots: ReadonlyMap<string, unknown>
    originBySessionId: ReadonlyMap<string, BotChatOriginOf>
    originByAutomationId: ReadonlyMap<string, BotChatOriginOf>
  },
  chatIds: readonly string[]
): Map<string, BotChatOriginOf> {
  const unnamed = chatIds.filter(
    (id) => !named.homeRoots.has(id) && !named.originBySessionId.has(id)
  )
  return new Map(
    [...db.listBotConversationActsFor(unnamed)].flatMap(([id, { automationId }]) =>
      automationId
        ? [[id, named.originByAutomationId.get(automationId) ?? UNNAMED_AUTOMATION] as const]
        : []
    )
  )
}

/** Open chats only: a closed chat keeps its record for good, so naming those would grow every Activity read. */
export function recordedAutomationChatNames(
  index: Pick<BotChatTreeIndex, 'base'> | null,
  inputs: BotChatInputs
): Map<string, string> {
  try {
    const build = index?.base(inputs.bot, inputs)
    return new Map(
      [...(build?.chats.values() ?? [])].flatMap((chat) =>
        chat.origin === 'automation' && !chat.closed && !build?.originBySessionId.has(chat.chatId)
          ? [chat.chatId, chat.liveSessionId ?? chat.chatId].map(
              (sessionId) => [sessionId, chat.originLabel ?? chat.title] as const
            )
          : []
      )
    )
  } catch (error) {
    console.error('[bots] failed to read automation chats for Activity:', error)
    return new Map()
  }
}
