// A teammate's Activity on the shared bot: built as the owner's is, from the teammate's own chats and
// automations alone. The owner's chats, automations, waits and Up next never show.
import type { Automation } from '#shared/automations/automation-definition'
import type { Bot } from '#shared/bot-types'
import type { BotActivityRead } from '#shared/bots/work/bot-activity-schema'
import type { BotShareCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { readBotChats } from '../../runtime/rpc/methods/bots/chats/chat-list'
import {
  lineageLiveSession,
  readAgentSessionRecordStore
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import {
  readBotActivity,
  runtimeBotActivityHost,
  type BotActivityHost
} from '../work/bot-activity-host'
import { chatsSharedWith } from './bot-chat-shares'
import { botShareChatIsTheirs } from './bot-share-chats'
import { teammateHomeListsAutomation } from './teammate-automations'

export async function readBotShareActivity(
  runtime: OrcaRuntimeService,
  scope: BotShareCallerScope,
  base: BotActivityHost = runtimeBotActivityHost(runtime)
): Promise<BotActivityRead> {
  const bot = runtime.parts.bots.records.list().find((entry) => entry.id === scope.botId)
  if (!bot) {
    throw new Error('bot_not_found')
  }
  const owns = botShareChatIsTheirs(runtime, scope)
  const every = await readBotChats(runtime, bot, null, false, 'sessions')
  const shared = chatsSharedWith(
    runtime,
    every.map((chat) => chat.id),
    scope.viewsOwnerList ? 'owner' : scope
  )
  const chats = every.filter((chat) => owns(chat.id) || shared.has(chat.id))
  const store = readAgentSessionRecordStore()
  const theirs = chats.map((chat) => ({
    // A /clear moves a chat to a new session; its workers are the live one's.
    sessionId: (store ? lineageLiveSession(store, chat.id)?.sessionId : undefined) ?? chat.id,
    title: chat.title ?? ''
  }))
  // Not the shared build cache: that one holds the owner's rows.
  const onTeam = runtime.parts.bots.records.shareRoles.teamOf(scope.botId) !== undefined
  const made = base
    .automations()
    .filter((entry) => teammateHomeListsAutomation(scope, entry, onTeam))
  return readBotActivity(botShareActivityHost(base, bot, theirs, made), bot.id)
}

/** The owner's Activity host with the teammate's chats as the bot's only sessions and theirs as its only
 *  automations, and none of the owner's threads, handed workspaces or Up next. */
export function botShareActivityHost(
  base: BotActivityHost,
  bot: Bot,
  theirs: readonly { sessionId: string; title: string }[],
  automations: readonly Automation[]
): BotActivityHost {
  return {
    ...base,
    bots: () => [bot],
    chatTabs: async () => theirs,
    // Their thread chats are among their chats; another person's threads are not.
    externalConversations: () => [],
    automations: () => automations,
    automationChats: undefined,
    handedWorktreeIds: undefined,
    pairedHandedAgents: undefined,
    upNext: undefined
  }
}
