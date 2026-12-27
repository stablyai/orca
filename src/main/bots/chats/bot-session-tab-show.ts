// A tab for one of a bot's chats in its home, shown without taking focus.
import type { Bot } from '../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { SessionTabClosingPart } from '../../runtime/session-lifecycle/close/session-tab-closing-part'
import { botSessionAgent } from '../turns/bot-preamble'

/** Publishes `sessionId`'s tab in the bot's home, without focus unless `activate`; publishing records it
 *  visible, so it lists under the bot and comes back after a restart. A chat that is no one's tab (a
 *  removed teammate's) is not shown. */
export async function showBotSessionTab(
  runtime: Pick<OrcaRuntimeService, 'publishStructuredAgentSessionTab' | 'chatTabPersonOf'>,
  bot: Pick<Bot, 'folderWorkspaceId' | 'agent'>,
  sessionId: string,
  { activate = false }: { activate?: boolean } = {}
): Promise<void> {
  // The agent shows its own chat: the tab is for whom the chat was created.
  const chatPerson = runtime.chatTabPersonOf(sessionId)
  if (chatPerson === 'no-one') {
    return
  }
  return runtime.publishStructuredAgentSessionTab({
    person: chatPerson,
    workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
    sessionId,
    agent: botSessionAgent(
      bot.agent,
      readAgentSessionRecordStore()?.getRecord(sessionId)?.provider
    ),
    activate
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
  runtime: Partial<
    Pick<
      OrcaRuntimeService,
      'hasPublishedStructuredAgentSessionTab' | 'projectStructuredAgentSessionTab'
    >
  > & { parts: { tabClose: Pick<SessionTabClosingPart, 'canSaveMainLayout'> } },
  host: BotSessionTabHost,
  bot: Pick<Bot, 'folderWorkspaceId' | 'agent'>,
  sessionId: string
): boolean {
  if (typeof runtime.hasPublishedStructuredAgentSessionTab !== 'function') {
    return true
  }
  const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
  const tabId = host.tabs?.getSessionTabId(sessionId) ?? undefined
  if (runtime.hasPublishedStructuredAgentSessionTab(workspaceId, sessionId, tabId)) {
    return true
  }
  // Main-owned layouts rebuild from persisted layout rows when backed by a layout store.
  const savesMainLayout = runtime.parts.tabClose.canSaveMainLayout()
  if (savesMainLayout || typeof runtime.projectStructuredAgentSessionTab !== 'function') {
    return false
  }
  runtime.projectStructuredAgentSessionTab({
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
