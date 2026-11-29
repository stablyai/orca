// A tab for one of a bot's chats in its home (or explicit workspace target), shown without taking focus.
import type { Bot } from '../../shared/bot-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../shared/workspace-layout/layout-owner-switch'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

/** Publishes `sessionId`'s tab in its workspace (the bot's home unless started elsewhere), without
 *  focus unless `activate`; publishing records it visible, so it lists under the bot and comes back after
 *  a restart. A chat that is no one's tab (a removed teammate's) is not shown. */
export async function showBotSessionTab(
  runtime: Pick<OrcaRuntimeService, 'publishStructuredAgentSessionTab' | 'chatTabPersonOf'>,
  bot: Pick<Bot, 'folderWorkspaceId' | 'agent'>,
  sessionId: string,
  options?: string | { activate?: boolean; workspaceId?: string }
): Promise<void> {
  // The agent shows its own chat: the tab is for whom the chat was created.
  const chatPerson = runtime.chatTabPersonOf(sessionId)
  if (chatPerson === 'no-one') {
    return
  }
  const workspaceId = typeof options === 'string' ? options : options?.workspaceId
  const activate =
    typeof options === 'object' && options !== null ? (options.activate ?? false) : false
  const targetWorkspaceId =
    workspaceId ??
    getStructuredAgentSessionHost()?.deps?.store.getConversation(sessionId)?.location.workspaceId ??
    folderWorkspaceKey(bot.folderWorkspaceId)
  return runtime.publishStructuredAgentSessionTab({
    person: chatPerson,
    workspaceId: targetWorkspaceId,
    sessionId,
    agent: bot.agent,
    activate
  })
}

export type BotSessionTabHost = {
  deps: { store: { isSessionTabVisible?: (sessionId: string) => boolean } }
  getSessionTabId?: (sessionId: string) => string | null
}

/** Keeps a persisted-visible bot tab in this host's live snapshot without reloading durable visibility. */
export function syncBotSessionTabSnapshot(
  runtime: Partial<
    Pick<
      OrcaRuntimeService,
      'hasPublishedStructuredAgentSessionTab' | 'projectStructuredAgentSessionTab'
    >
  >,
  host: BotSessionTabHost,
  bot: Pick<Bot, 'folderWorkspaceId' | 'agent'>,
  sessionId: string
): boolean {
  if (typeof runtime.hasPublishedStructuredAgentSessionTab !== 'function') {
    return true
  }
  const workspaceId =
    getStructuredAgentSessionHost()?.deps?.store.getConversation(sessionId)?.location.workspaceId ??
    folderWorkspaceKey(bot.folderWorkspaceId)
  const tabId = host.getSessionTabId?.(sessionId) ?? undefined
  if (runtime.hasPublishedStructuredAgentSessionTab(workspaceId, sessionId, tabId)) {
    return true
  }
  // Main-owned layouts rebuild from persisted layout rows, so missing rows must take the full save path.
  if (ORCA_LAYOUT_OWNER_IS_MAIN || typeof runtime.projectStructuredAgentSessionTab !== 'function') {
    return false
  }
  runtime.projectStructuredAgentSessionTab({
    workspaceId,
    sessionId,
    agent: bot.agent,
    activate: false,
    // Pre-hydration restores persisted groups and placeBotHomeInSnapshot pins Home first, avoiding a full-partition clone.
    savedOrder: undefined,
    ...(tabId ? { tabId } : {}),
    eligible: () =>
      host.deps.store.isSessionTabVisible?.(sessionId) === true &&
      (!tabId || host.getSessionTabId?.(sessionId) === tabId)
  })
  return true
}
