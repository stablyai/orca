// Names a bot's chat by the automation recorded when its run started it, for chats no saved run names.
import type { Automation } from '../../shared/automations/automation-definition'
import type { AgentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { BotChatOrigin } from '../../shared/bots/bot-chat-tree'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type {
  BotChatBaseBuild,
  BotChatBaseChat,
  BotChatBaseContext,
  BotChatInputs
} from './bot-chat-tree-base'
import type { BotChatTreeIndex } from './bot-chat-tree-index'

export type BotChatOriginOf = {
  origin: BotChatOrigin
  label?: string
  title?: string
  automationId?: string
}

export function automationChatOrigin({ id, name }: Automation): BotChatOriginOf {
  return { origin: 'automation', label: name, title: name, automationId: id }
}

const unnamedOrigin = (automationId: string): BotChatOriginOf => ({
  origin: 'automation',
  automationId
})

/** What a chat's row says of its origin besides its kind. */
export function botChatOriginFacts(
  origin: BotChatOriginOf | undefined,
  { lastTurn, botContextKeys }: Pick<AgentSessionConversationView, 'lastTurn' | 'botContextKeys'>
): Pick<BotChatBaseChat, 'originLabel' | 'foldableRunOf'> {
  const ended =
    lastTurn?.state === 'settled' &&
    lastTurn.outcome !== 'failure' &&
    lastTurn.outcome !== 'interruption'
  const foldable = ended && !botContextKeys?.personTurns
  return {
    ...(origin?.label ? { originLabel: origin.label } : {}),
    ...(foldable && origin?.automationId ? { foldableRunOf: origin.automationId } : {})
  }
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
        ? [
            [
              id,
              named.originByAutomationId.get(automationId) ?? unnamedOrigin(automationId)
            ] as const
          ]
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
    const names = new Map<string, string>()
    for (const chat of build?.openRecordedChats.values() ?? []) {
      const name = chat.originLabel ?? chat.title
      names.set(chat.chatId, name)
      if (chat.liveSessionId) {
        names.set(chat.liveSessionId, name)
      }
    }
    return names
  } catch (error) {
    console.error('[bots] failed to read automation chats for Activity:', error)
    return new Map()
  }
}

export function setBotBaseChat(
  build: Pick<BotChatBaseBuild, 'chats' | 'openRecordedChats' | 'originBySessionId'>,
  chat: BotChatBaseChat
): void {
  build.chats.set(chat.chatId, chat)
  if (chat.origin === 'automation' && !chat.closed && !build.originBySessionId.has(chat.chatId)) {
    build.openRecordedChats.set(chat.chatId, chat)
  } else {
    build.openRecordedChats.delete(chat.chatId)
  }
}

export function changedChatOrigins(
  ctx: BotChatBaseContext,
  build: BotChatBaseBuild,
  ids: ReadonlySet<string>
) {
  return ids.size > 1
    ? recordedAutomationChatOrigins(ctx.db, build, [...ids].map(build.rootOf))
    : undefined
}
