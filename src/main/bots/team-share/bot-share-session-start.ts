// A teammate's New chat on a shared bot: their own chat on the agent they picked (else the bot's),
// acting for them, with no tab on the host: its tab is on their computer. An empty chat is reused
// only when it is already theirs, never the owner's or another teammate's.
import type { Bot } from '../../../shared/bot-types'
import type { BotShareCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { startBotSession } from '../chats/bot-chat-session'
import { openEmptyBotChat, runtimeBotChatTreeHost } from '../chat-tree/bot-chat-tree-host'
import { botShareAsker, emptyChatReusableBy } from './bot-share-chats'
import { openBotShareNewChat } from './bot-share-new-chats'
import { OWNER_ACTS_FOR } from '../../../shared/bots/access/bot-acts-for'
import { teammateTabListKey } from './teammate-rules'

export async function startBotShareSession(
  runtime: OrcaRuntimeService,
  bot: Bot,
  scope: BotShareCallerScope,
  /** Their device's id for this new chat: one chat per id, whether it comes live or held. */
  newChatId?: string,
  preserveSetup?: boolean
): Promise<string> {
  if (!newChatId) {
    return await startNewBotShareSession(runtime, bot, scope, preserveSetup)
  }
  const viewer = scope.viewedBy
  return await openBotShareNewChat(
    runtime.getOrchestrationDb(),
    viewer
      ? {
          botId: bot.id,
          accountId: viewer === 'owner' ? 'owner' : viewer.accountId,
          newChatId,
          list: teammateTabListKey(scope)
        }
      : {
          botId: bot.id,
          accountId: scope.accountId,
          newChatId,
          // In the owner's workspace the same id opens a chat apart from their own list's.
          ...(scope.viewsOwnerList ? { list: 'owner' } : {})
        },
    () => startNewBotShareSession(runtime, bot, scope, preserveSetup)
  )
}

async function startNewBotShareSession(
  runtime: OrcaRuntimeService,
  bot: Bot,
  scope: BotShareCallerScope,
  preserveSetup?: boolean
): Promise<string> {
  const setupOpt = preserveSetup ? { preserveSetup: true as const } : {}
  if (scope.viewsOwnerList) {
    // Their chat beside the owner's: theirs, listed with his; no one's empty chat is reused.
    return await startBotSession(runtime, bot, {
      actsFor: { actsFor: [botShareAsker(bot, scope)], listHolder: 'owner' },
      ...setupOpt
    })
  }
  const viewer = scope.viewedBy
  if (viewer) {
    // The viewer's chat beside theirs: the viewer's, listed with theirs; no one's empty chat is reused.
    return await startBotSession(runtime, bot, {
      actsFor: {
        actsFor:
          viewer === 'owner' ? [...OWNER_ACTS_FOR] : [botShareAsker(bot, { ...scope, ...viewer })],
        listHolder: teammateTabListKey(scope)
      },
      ...setupOpt
    })
  }
  const empty = await openEmptyBotChat(
    runtimeBotChatTreeHost(runtime),
    bot,
    emptyChatReusableBy(runtime, scope)
  ).catch((error: unknown) => {
    console.error('[bots] failed to look for a teammate’s empty chat to reuse:', error)
    return null
  })
  return (
    empty ??
    (await startBotSession(runtime, bot, {
      actsFor: { actsFor: [botShareAsker(bot, scope)] },
      ...setupOpt
    }))
  )
}
