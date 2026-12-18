import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { JournalWriterCommit } from '../../native-chat/agent-session-journal/journal-writer-changes'
import type { PluginHookPayload } from '../../../shared/plugins/events/plugin-hook-payloads'
import { notifyPluginHook, pluginHookWanted } from './plugin-hook-dispatch'

// Why: Claude chats answer through Claude Code's own hooks, which can also deny.
const HOOKED_BY_CLAUDE = 'claude'
const MAX_OPEN_CALLS_PER_CHAT = 512
const MAX_CHATS_WITH_OPEN_CALLS = 256

type ChatRecord = Pick<AgentSessionRecord, 'provider' | 'location'>
type ToolCallPayload = PluginHookPayload<'agent.tool.before'>

/**
 * `agent.tool.before`/`.after` for chats whose agent has no hook Orca can wait on: reported from
 * the chat's own saved tool calls, so only observed. A call counts once it is seen running in a
 * live write and is reported finished once; history (catch-up, forks, crash recovery) never is.
 */
export function createChatToolPluginHooks(readRecord: (chatId: string) => ChatRecord | null) {
  // Why: the start's payload is kept, since a file edit can close as a diff row with no tool name.
  const open = new Map<string, Map<string, ToolCallPayload>>()

  const payload = (
    chatId: string,
    record: ChatRecord,
    item: AgentJournalRenderItem
  ): ToolCallPayload | null =>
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

  // An ACP call's arguments can arrive after it starts: the latest row wins, the start fills gaps.
  const latest = (started: ToolCallPayload, now: ToolCallPayload | null): ToolCallPayload =>
    now ? { ...now, input: now.input ?? started.input } : started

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
      open.delete(chatId)
      return
    }
    for (const item of items) {
      if (item.recovered) {
        continue
      }
      const calls = open.get(chatId)
      if (item.body.kind === 'tool-call' && item.body.state === 'running') {
        const event = payload(chatId, record, item)
        const started = calls?.get(item.itemId)
        if (started && event) {
          calls?.set(item.itemId, latest(started, event))
        }
        if (!event || started) {
          continue
        }
        const next = calls ?? new Map<string, ToolCallPayload>()
        if (next.size >= MAX_OPEN_CALLS_PER_CHAT) {
          next.delete(next.keys().next().value ?? '')
        }
        next.set(item.itemId, event)
        if (!calls && open.size >= MAX_CHATS_WITH_OPEN_CALLS) {
          open.delete(open.keys().next().value ?? '')
        }
        open.set(chatId, next)
        notifyPluginHook('agent.tool.before', event)
        continue
      }
      const started = calls?.get(item.itemId)
      if (!calls || !started) {
        // An ACP call can arrive already finished: its first live row is its whole life.
        const whole = payload(chatId, record, item)
        if (whole && item.revision === 1 && item.turnScope && item.turnScope.kind !== 'unknown') {
          notifyPluginHook('agent.tool.before', whole)
          const output = item.body.kind === 'tool-call' ? item.body.output : undefined
          notifyPluginHook('agent.tool.after', {
            ...whole,
            ...(output !== undefined ? { output } : {})
          })
        }
        continue
      }
      calls.delete(item.itemId)
      if (calls.size === 0) {
        open.delete(chatId)
      }
      const output = item.body.kind === 'tool-call' ? item.body.output : undefined
      notifyPluginHook('agent.tool.after', {
        ...latest(started, payload(chatId, record, item)),
        ...(output !== undefined ? { output } : {})
      })
    }
  }

  return { observe }
}
