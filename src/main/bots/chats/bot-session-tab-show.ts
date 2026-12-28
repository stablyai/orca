// A tab for one of a bot's chats in its home, shown without taking focus.
import type { Bot } from '#shared/bot-types'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { ChatTabPublishing } from '../../runtime/session-tabs/chat/background-chat-tab-publication'
import type { ChatTabsPart } from '../../runtime/session-tabs/chat/chat-tabs-part'
import type { StructuredSessionTabPublicationInput } from '../../runtime/session-tabs/chat/structured-session-tab-publication'
import type { SessionTabClosingPart } from '../../runtime/session-lifecycle/close/session-tab-closing-part'
import { botSessionAgent } from '../turns/bot-preamble'

/** Publishes `sessionId`'s tab in the bot's home, without focus unless `activate`; publishing records it
 *  visible, so it lists under the bot and comes back after a restart. A chat that is no one's tab (a
 *  removed teammate's) is not shown. */
export async function showBotSessionTab(
  chats: ChatTabPublishing,
  bot: Pick<Bot, 'folderWorkspaceId' | 'agent'>,
  sessionId: string,
  {
    activate = false,
    workspaceAuthority
  }: {
    activate?: boolean
    workspaceAuthority?: StructuredSessionTabPublicationInput['workspaceAuthority']
  } = {}
): Promise<void> {
  // The agent shows its own chat: the tab is for whom the chat was created.
  const chatPerson = chats.chatTabPersonOf(sessionId)
  if (chatPerson === 'no-one') {
    return
  }
  return chats.publishStructuredAgentSessionTab({
    person: chatPerson,
    workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
    sessionId,
    agent: botSessionAgent(
      bot.agent,
      readAgentSessionRecordStore()?.getRecord(sessionId)?.provider
    ),
    activate,
    ...(workspaceAuthority ? { workspaceAuthority } : {})
  })
}

export type BotSessionTabHost = {
  deps: {
    store: {
      getConversation: (sessionId: string) => { provider: string } | null | undefined
      isSessionTabVisible?: (sessionId: string) => boolean
    }
  }
  tabs?: { getSessionTabId: (sessionId: string) => string | null }
}

/** Keeps a persisted-visible bot tab in this host's live snapshot without reloading durable visibility. */
export function syncBotSessionTabSnapshot(
  {
    chats,
    tabClose
  }: {
    chats: Pick<
      ChatTabsPart,
      'hasPublishedStructuredAgentSessionTab' | 'projectStructuredAgentSessionTab'
    >
    tabClose: Pick<SessionTabClosingPart, 'canSaveMainLayout'>
  },
  host: BotSessionTabHost,
  bot: Pick<Bot, 'folderWorkspaceId' | 'agent'>,
  sessionId: string
): boolean {
  const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
  const tabId = host.tabs?.getSessionTabId(sessionId) ?? undefined
  if (chats.hasPublishedStructuredAgentSessionTab(workspaceId, sessionId, tabId)) {
    return true
  }
  // Main-owned layouts rebuild from persisted layout rows when backed by a layout store.
  if (tabClose.canSaveMainLayout()) {
    return false
  }
  chats.projectStructuredAgentSessionTab({
    workspaceId,
    sessionId,
    agent: botSessionAgent(bot.agent, host.deps.store.getConversation(sessionId)?.provider),
    activate: false,
    // Pre-hydration restores persisted groups and placeBotHomeInSnapshot pins Home first, avoiding a full-partition clone.
    savedOrder: undefined,
    ...(tabId ? { tabId } : {}),
    eligible: () =>
      host.deps.store.isSessionTabVisible?.(sessionId) === true &&
      (!tabId || host.tabs?.getSessionTabId(sessionId) === tabId)
  })
  return true
}
