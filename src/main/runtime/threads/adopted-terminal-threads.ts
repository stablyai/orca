import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import type { ThreadRecord } from '#shared/threads/thread-record'
import { rowConversationOwners } from '../../ai-vault/structured-sessions/history-row-ownership-lookup'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { bestOwnership } from '../../native-chat/agent-session-wire/host/structured-provider-session-ownership'
import type { AdoptingChat } from './thread-changes'
import { readThreadTabs, threadStillRuns, type ThreadTabs } from './thread-tabs'
import type { ThreadsDeps } from './threads-contract'

/** For one pass over the records: the chat that holds a thread's conversation now, if no terminal has it open. */
export function adoptingChatLookup(
  deps: Pick<ThreadsDeps, 'host' | 'agents' | 'records'>,
  isWorker: (pane: string) => boolean
): (record: ThreadRecord) => AdoptingChat | undefined {
  const store = getStructuredAgentSessionHost()?.deps.store
  if (!store) {
    return () => undefined
  }
  const ownersOf = rowConversationOwners(store)
  let tabs: ThreadTabs | undefined
  return (record) => {
    const { workspace, agent, provider } = record
    const owner =
      provider &&
      bestOwnership(ownersOf(agent, provider).filter((chat) => chat.workspaceId === workspace))
    if (!owner) {
      return undefined
    }
    tabs ??= readThreadTabs(deps)
    const isOpen =
      tabs.isShown(record) || tabs.panesOf(record).length > 0 || threadStillRuns(deps, record)
    const chat = isOpen ? undefined : store.getConversation(owner.sessionId)
    if (!chat) {
      return undefined
    }
    const pane = chatPaneKey(chat.sessionId)
    return {
      thread: { workspace, agent: chat.provider, chat: chat.sessionId, pane },
      needsLook: !chat.lastTurn && !isWorker(pane)
    }
  }
}
