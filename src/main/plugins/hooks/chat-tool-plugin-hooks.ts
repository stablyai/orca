import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { JournalWriterCommit } from '../../native-chat/agent-session-journal/journal-writer-changes'
import type { PluginHookPayload } from '../../../shared/plugins/events/plugin-hook-payloads'
import { notifyPluginHook, pluginHookWanted } from './plugin-hook-dispatch'

// Why: Claude chats answer through Claude Code's own hooks, which can also deny.
const HOOKED_BY_CLAUDE = 'claude'
const MAX_CALLS_PER_CHAT = 512
const MAX_CHATS = 256

type ChatRecord = Pick<AgentSessionRecord, 'provider' | 'location'>
type ToolCallPayload = PluginHookPayload<'agent.tool.before'>
/** Calls reported started and not yet finished, and those already reported finished. */
type ChatCalls = { open: Map<string, ToolCallPayload>; done: Set<string> }

/**
 * `agent.tool.before`/`.after` for chats whose agent has no hook Orca can wait on: reported from
 * the chat's own saved tool calls, so only observed. A call counts once it is seen in a live write
 * (a call first seen finished reports both) and is reported finished once; history (catch-up,
 * a replaced timeline, forks, crash recovery) never is.
 */
export function createChatToolPluginHooks(
  readRecord: (chatId: string) => ChatRecord | null,
  maxChats = MAX_CHATS
) {
  const chats = new Map<string, ChatCalls>()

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

  /** Room for one more chat: deleted chats go first, then ones with no call outstanding, so a
   *  started call always keeps its `after`. */
  const callsOf = (chatId: string): ChatCalls => {
    const known = chats.get(chatId)
    if (known) {
      return known
    }
    if (chats.size >= maxChats) {
      for (const [id, calls] of chats) {
        if (!readRecord(id) || calls.open.size === 0) {
          chats.delete(id)
        }
        if (chats.size < maxChats) {
          break
        }
      }
    }
    const made: ChatCalls = { open: new Map(), done: new Set() }
    chats.set(chatId, made)
    return made
  }

  const bounded = <T>(entries: Map<string, T> | Set<string>) => {
    if (entries.size > MAX_CALLS_PER_CHAT) {
      entries.delete(entries.keys().next().value ?? '')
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
      chats.delete(chatId)
      return
    }
    for (const item of items) {
      if (item.recovered) {
        continue
      }
      const event = payload(chatId, record, item)
      const calls = chats.get(chatId)
      const started = calls?.open.get(item.itemId)
      if (item.body.kind === 'tool-call' && item.body.state === 'running') {
        if (started) {
          calls?.open.set(item.itemId, latest(started, event))
        } else if (event && !calls?.done.has(item.itemId)) {
          const made = callsOf(chatId)
          made.open.set(item.itemId, event)
          bounded(made.open)
          notifyPluginHook('agent.tool.before', event)
        }
        continue
      }
      // A call first seen finished (an ACP call that arrives done, or start and end in one write)
      // reports both; a diff row only closes a call it started.
      const live =
        item.body.kind === 'tool-call' && item.turnScope && item.turnScope.kind !== 'unknown'
      const finished = started ? latest(started, event) : live ? event : null
      if (!finished || calls?.done.has(item.itemId)) {
        continue
      }
      const made = callsOf(chatId)
      made.open.delete(item.itemId)
      made.done.add(item.itemId)
      bounded(made.done)
      if (!started) {
        notifyPluginHook('agent.tool.before', finished)
      }
      const output = item.body.kind === 'tool-call' ? item.body.output : undefined
      notifyPluginHook('agent.tool.after', {
        ...finished,
        ...(output !== undefined ? { output } : {})
      })
    }
  }

  return { observe }
}
