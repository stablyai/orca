// A /clear that keeps a Home Chat's session still begins that Home again, as a new Home session does.
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { Bot } from '#shared/bot-types'
import { botHomeOfSession, botHomeStartedAt, type BotHomeOf } from '#shared/bots/chats/bot-home-of'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { BotController } from '../core/bot-controller'
import { persistBotStore, requireBotStore } from '../core/bot-controller-store'

export type ClearedBotChat = {
  botId: string
  sessionId: string
  clearedAt: number
  rootOf?: (sessionId: string) => string
}

function withHomeStartedAt(bot: Bot, of: BotHomeOf, at: number): Bot {
  return of === 'owner'
    ? { ...bot, chatStartedAt: at }
    : {
        ...bot,
        shares: bot.shares?.map((share) =>
          share.kind === 'account' && share.accountId === of.accountId
            ? { ...share, homeStartedAt: at }
            : share
        )
      }
}

/** Stamps the Home that was cleared, never earlier than it is; any other chat changes nothing. */
export async function saveClearedHome(
  deps: {
    getStore: () => RuntimeStore | null
    notifyBotsWritten: (catalogChanged: boolean) => void
  },
  { botId, sessionId, clearedAt, rootOf }: ClearedBotChat,
  homeResults: BotController['homeResults']
): Promise<void> {
  const store = requireBotStore(deps.getStore())
  const bot = store.getBots().find((entry) => entry.id === botId)
  const of = bot && botHomeOfSession(bot, sessionId, rootOf)
  if (!bot || !of || clearedAt <= (botHomeStartedAt(bot, of) ?? 0)) {
    return
  }
  store.saveBot({ ...withHomeStartedAt(bot, of, clearedAt), updatedAt: Date.now() })
  if (of === 'owner') {
    homeResults.forget(bot, clearedAt)
  }
  deps.notifyBotsWritten(false)
  // Durable now, as a new Home's pointer is, so a quit soon after keeps it.
  await persistBotStore(store)
}

export function createBotContextClearedHook(deps: {
  botOfRecord: (record: AgentSessionRecord) => Bot | null
  bots: Pick<BotController, 'homeCleared'>
  rootOfSession?: (sessionId: string) => string
}) {
  return async (record: AgentSessionRecord, clearedAt: number): Promise<void> => {
    const bot = deps.botOfRecord(record)
    if (bot) {
      const { sessionId } = record
      await deps.bots.homeCleared({
        botId: bot.id,
        sessionId,
        clearedAt,
        rootOf: deps.rootOfSession
      })
    }
  }
}
