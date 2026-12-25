import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { JournalWriterCommit } from '../../native-chat/agent-session-journal/writing/journal-writer-changes'
import type { PluginHookPayload } from '../../../shared/plugins/events/plugin-hook-payloads'
import { notifyPluginHook, pluginHookWanted } from './plugin-hook-dispatch'

// Why: Claude chats answer through Claude Code's own hooks, which can also deny.
const HOOKED_BY_CLAUDE = 'claude'
const MAX_OPEN_CALLS = 4096
const MAX_FINISHED_CALLS = 8192

type ChatRecord = Pick<AgentSessionRecord, 'provider' | 'location'>
type ToolCallPayload = PluginHookPayload<'agent.tool.before'>

/**
 * `agent.tool.before`/`.after` for chats whose agent has no hook Orca can wait on: reported from
 * the chat's own saved tool calls, so only observed. A call counts once it is seen in a live write
 * (a call first seen finished reports both) and is reported finished once; history (catch-up,
 * a replaced timeline, forks, crash recovery) never is.
 */
export function createChatToolPluginHooks(
  readRecord: (chatId: string) => ChatRecord | null,
  limits = { open: MAX_OPEN_CALLS, finished: MAX_FINISHED_CALLS }
) {
  // Keyed by chat and item across all chats, so one bound covers every chat.
  const open = new Map<string, ToolCallPayload>()
  const finished = new Set<string>()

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

  const finish = (key: string, call: ToolCallPayload, output: unknown): void => {
    open.delete(key)
    finished.add(key)
    if (finished.size > limits.finished) {
      finished.delete(finished.values().next().value ?? '')
    }
    notifyPluginHook('agent.tool.after', {
      ...call,
      ...(output !== undefined ? { output } : {})
    })
  }

  const start = (key: string, call: ToolCallPayload): void => {
    open.set(key, call)
    notifyPluginHook('agent.tool.before', call)
    // Past the bound the oldest call is closed now, without output, rather than left unpaired.
    if (open.size > limits.open) {
      const [oldest, started] = open.entries().next().value ?? []
      if (oldest !== undefined && started) {
        finish(oldest, started, undefined)
      }
    }
  }

  const observe = (chatId: string, commit: JournalWriterCommit | undefined): void => {
    const publication = commit?.publication
    const items = publication?.items
    if (
      !commit ||
      !publication ||
      !items?.length ||
      commit.forkInstalled ||
      commit.openRecovery ||
      publication.historyCatchUp ||
      publication.resetPrompts
    ) {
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
      if (item.recovered) {
        continue
      }
      const key = `${chatId}\n${item.itemId}`
      const event = payload(chatId, record, item)
      const started = open.get(key)
      if (item.body.kind === 'tool-call' && item.body.state === 'running') {
        if (started) {
          open.set(key, latest(started, event))
        } else if (event && !finished.has(key)) {
          start(key, event)
        }
        continue
      }
      // A call first seen finished (an ACP call that arrives done, or start and end in one write)
      // reports both; a diff row only closes a call it started.
      const live =
        item.body.kind === 'tool-call' && item.turnScope && item.turnScope.kind !== 'unknown'
      const call = started ? latest(started, event) : live ? event : null
      if (!call || finished.has(key)) {
        continue
      }
      if (!started) {
        notifyPluginHook('agent.tool.before', call)
      }
      finish(key, call, item.body.kind === 'tool-call' ? item.body.output : undefined)
    }
  }

  return { observe }
}
