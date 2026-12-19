// A Home Chat bears its person's Home name exactly while a pointer names it; a Home a new one
// replaced gives the name up and becomes an ordinary chat of the agent's.
import type { Bot } from '../../shared/bot-types'
import {
  BOT_HOME_NAME,
  botHomes,
  legacyTeammateHomeNames,
  type BotHomeOf
} from '../../shared/bots/bot-home-of'
import { BOT_CONTINUED_CHAT_NAME } from '../../shared/agent-session/conversation-context/agent-session-continuation'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { workspaceConversationKeys } from '../runtime/agent-session/records/agent-session-conversation-key-index'
import { createCanonicalOrcaSessionResolver } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'

/** A chat Orca named Home: the bot's Chat, or one replaced before replaced Homes were renamed. */
export function bearsBotHomeName(conversation: {
  conversationName?: string
  conversationNameSource?: 'user'
}): boolean {
  return (
    conversation.conversationName === BOT_HOME_NAME &&
    conversation.conversationNameSource === 'user'
  )
}

export type BotHomeHost = Pick<
  StructuredAgentSessionHost,
  'setUserConversationName' | 'isSessionTabVisible' | 'setSessionTabVisibility'
> & {
  deps: {
    store: Pick<
      StructuredAgentSessionHost['deps']['store'],
      'listConversations' | 'lineageRevision'
    > &
      Partial<
        Pick<
          StructuredAgentSessionHost['deps']['store'],
          | 'latestClearedFrom'
          | 'listClearedFrom'
          | 'conversationsKeyedBy'
          | 'isSessionUnreadable'
          | 'isSessionInBackground'
          | 'compareAndSetConversationName'
        >
      >
  } & Partial<Pick<StructuredAgentSessionHost['deps'], 'conversationNaming'>>
}

/** A chat's /clear root, as the host's records chain it. */
export function botHomeRootOf(host: Pick<BotHomeHost, 'deps'>): (sessionId: string) => string {
  const { store } = host.deps
  const resolve = createCanonicalOrcaSessionResolver({
    listRecords: store.listConversations,
    lineageRevision: store.lineageRevision,
    ...(store.latestClearedFrom ? { latestClearedFrom: store.latestClearedFrom } : {}),
    ...(store.listClearedFrom ? { listClearedFrom: store.listClearedFrom } : {})
  })
  return (id) => (isOrcaSessionId(id) ? resolve(id) : id)
}

/** A new Home Chat: the owner's is named Home; a teammate's is stored unnamed, and every read titles
 *  it from their share row (agent-session-record-home-names.ts). The owner's Home it replaced keeps no tab,
 *  even when its stop won but its tab bookkeeping lost a race, so no restore reopens it; and it gives
 *  up any name Orca gave it (older builds saved "<name>’s Home"), so it is named from its content. */
export async function nameNewHome(
  host: BotHomeHost,
  bot: Bot,
  of: BotHomeOf,
  sessionId: string,
  replaced: string | null | undefined
): Promise<void> {
  if (of === 'owner') {
    await host.setUserConversationName(sessionId, BOT_HOME_NAME, 'rename')
  }
  // A teammate's Home has no host tab of its own: one there is the owner's, opened by him.
  if (of === 'owner' && replaced && host.isSessionTabVisible(replaced)) {
    await host.setSessionTabVisibility(replaced, false)
  }
  if (replaced && of !== 'owner') {
    for (const name of legacyTeammateHomeNames(bot, of)) {
      await releaseName(host, replaced, name)
    }
  }
  await releaseReplacedHomes(host, bot)
}

/** Every chat in the agent's home named "Home" but a current Home gives up the name and is named from
 *  its content, as side chats are: the sweep for Homes older builds replaced. */
export async function releaseReplacedHomes(host: BotHomeHost, bot: Bot): Promise<void> {
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  // By /clear root, so a Home continued by /clear stays a Home.
  const rootOf = botHomeRootOf(host)
  const current = new Set(botHomes(bot).map((entry) => rootOf(entry.sessionId)))
  const conversations =
    typeof host.deps.store.conversationsKeyedBy === 'function'
      ? host.deps.store.conversationsKeyedBy(workspaceConversationKeys, home)
      : host.deps.store.listConversations()
  for (const conversation of conversations) {
    if (
      conversation.conversationName !== BOT_HOME_NAME ||
      conversation.location.workspaceId !== home ||
      current.has(rootOf(conversation.sessionId))
    ) {
      continue
    }
    if (bearsBotHomeName(conversation)) {
      await releaseName(host, conversation.sessionId, BOT_HOME_NAME)
    } else if (!conversation.forkedFrom) {
      await renameContinuedChat(host, conversation)
    }
  }
}

/** A hand-off an older build titled Home: renamed plainly and retitled live. Name-if-current, so a
 *  rename or newer name since wins and nothing is published. */
async function renameContinuedChat(
  host: BotHomeHost,
  chat: Pick<AgentSessionRecord, 'sessionId' | 'providerContextBoundary'>
): Promise<void> {
  const named = await host.deps.store
    .compareAndSetConversationName?.(
      chat.sessionId,
      BOT_CONTINUED_CHAT_NAME,
      BOT_HOME_NAME,
      chat.providerContextBoundary?.operationId ?? null
    )
    .catch((error: unknown) => {
      console.warn('[bots] renaming a continued chat failed:', error)
      return null
    })
  if (named) {
    host.deps.conversationNaming?.publishName(named.location.workspaceId, named.sessionId)
  }
}

/** Naming is metadata: a chat that cannot be renamed keeps its name, blocking nothing. */
async function releaseName(host: BotHomeHost, sessionId: string, name: string): Promise<void> {
  await host
    .setUserConversationName(sessionId, name, 'release')
    .catch((error: unknown) => console.warn('[bots] renaming a replaced Home Chat failed:', error))
}
