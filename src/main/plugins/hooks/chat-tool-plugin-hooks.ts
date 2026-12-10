import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { JournalWriterCommit } from '../../native-chat/agent-session-journal/journal-writer-changes'
import { notifyPluginHook, pluginHookWanted } from './plugin-hook-dispatch'

// Why: Claude chats answer through Claude Code's own hooks, which can also deny.
const HOOKED_BY_CLAUDE = 'claude'
const MAX_OPEN_CALLS_PER_CHAT = 512

type ChatRecord = Pick<AgentSessionRecord, 'provider' | 'location'>

/**
 * `agent.tool.before`/`.after` for chats whose agent has no hook Orca can wait on: reported from
 * the chat's own saved tool calls, so only observed. A call counts once it is seen running in a
 * live write and is reported finished once; history (catch-up, forks, crash recovery) never is.
 */
export function createChatToolPluginHooks(readRecord: (chatId: string) => ChatRecord | null) {
  const open = new Map<string, Set<string>>()

  const payload = (chatId: string, record: ChatRecord, item: AgentJournalRenderItem) =>
    item.body.kind === 'tool-call' && item.body.name
      ? {
          agent: record.provider.slice(0, 64),
          workspaceId: record.location.workspaceId || null,
          chatId,
          tool: item.body.name.slice(0, 256),
          input: item.body.input ?? null,
          ...(item.body.callId ? { callId: item.body.callId.slice(0, 256) } : {})
        }
      : null

  const observe = (chatId: string, commit: JournalWriterCommit | undefined): void => {
    const items = commit?.publication?.items
    if (!commit || !items?.length || commit.forkInstalled || commit.openRecovery) {
      return
    }
    if (!pluginHookWanted('agent.tool.before') && !pluginHookWanted('agent.tool.after')) {
      return
    }
    const record = readRecord(chatId)
    if (!record || record.provider === HOOKED_BY_CLAUDE) {
      return
    }
    for (const item of items) {
      if (item.body.kind !== 'tool-call' || item.recovered) {
        continue
      }
      const calls = open.get(chatId)
      const event = payload(chatId, record, item)
      if (!event) {
        continue
      }
      if (item.body.state === 'running') {
        if (calls?.has(item.itemId)) {
          continue
        }
        const next = calls ?? new Set<string>()
        if (next.size >= MAX_OPEN_CALLS_PER_CHAT) {
          next.delete(next.values().next().value ?? '')
        }
        next.add(item.itemId)
        open.set(chatId, next)
        notifyPluginHook('agent.tool.before', event)
        continue
      }
      if (calls?.delete(item.itemId)) {
        if (calls.size === 0) {
          open.delete(chatId)
        }
        const output = item.body.output
        notifyPluginHook('agent.tool.after', {
          ...event,
          ...(output !== undefined ? { output } : {})
        })
      }
    }
  }

  return { observe }
}
