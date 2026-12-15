import { isBotProseBlock } from '../../../shared/bot-quiet-result'
import { isAgentSessionReplyBoundaryFrame } from '../../../shared/agent-session/journal/agent-session-reply-boundary'
import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { isRootAgentJournalItem } from '../../../shared/agent-session/journal/agent-session-journal-producer'
import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { ClaudeToolUse } from '../structured/journal/claude-structured-item-translation'
import type { NativeChatBackgroundTaskBlock } from '../../../shared/native-chat/native-chat-types'
import type { ClaudeBackgroundTaskRow } from '../background-tasks/claude-background-task-row-lifecycle'
import { isSettledBackgroundTaskState } from '../../../shared/native-chat/input/task-lists/native-chat-background-task-row'
import type { ClaudeOpenTurn } from '../structured/turns/claude-open-turn'
import type { AgentJournalItemIdentity } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import {
  claudeTurnLifecycleIdentity,
  type ClaudeCurrentTurn
} from '../structured/turns/claude-turn-lifecycle-item'

/**
 * The root turn the last app left running for a kept agent. Its output since then replays into this
 * record, so the turn ends once, where it began, rather than staying open beside a second one.
 */
export function keptClaudeTurn(
  items: readonly AgentJournalRenderItem[],
  providerSessionId: string
):
  | { kind: 'turn'; turn: ClaudeCurrentTurn; rootWordsReplyKey: string | null }
  | { kind: 'command'; identity: AgentJournalItemIdentity; body: AgentJournalItemBody }
  | null {
  const running = items.findLast(
    (item) => isRootAgentJournalItem(item) && readAgentJournalTurn(item.body)?.state === 'running'
  )
  const turn = running ? readAgentJournalTurn(running.body) : null
  if (!running || !turn?.turnId || turn.startedAt === undefined) {
    return null
  }
  if (
    running.itemId !==
    agentJournalItemKey(claudeTurnLifecycleIdentity(providerSessionId, turn.turnId))
  ) {
    // A slash command's row ends only through the command this app never started, so it is
    // settled as a relaunch settles it (a running row would hold back every later message).
    const identity = parseAgentJournalItemKey(running.itemId)
    const body = unverifiedTurnBody(running.body)
    return identity && body ? { kind: 'command', identity, body } : null
  }
  return {
    kind: 'turn',
    rootWordsReplyKey: keptRootWordsReply(items, running.itemId),
    turn: {
      sessionId: providerSessionId,
      turnId: turn.turnId,
      startedAt: turn.startedAt,
      ...(turn.requestedAt !== undefined ? { requestedAt: turn.requestedAt } : {}),
      userItemId: turn.userItemId ?? running.itemId,
      ...(turn.originTurnItemId ? { originTurnItemId: turn.originTurnItemId } : {})
    }
  }
}

function keptRootWordsReply(
  items: readonly AgentJournalRenderItem[],
  turnId: string
): string | null {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!
    if (
      !isRootAgentJournalItem(item) ||
      item.turnScope?.kind !== 'turn' ||
      item.turnScope.turnItemId !== turnId
    ) {
      continue
    }
    const { body } = item
    if (
      body.kind === 'tool-call' ||
      body.kind === 'diff' ||
      (body.kind === 'status' && isAgentSessionReplyBoundaryFrame(body.providerFrame))
    ) {
      break
    }
    if (body.kind !== 'message') {
      continue
    }
    if (body.role === 'user') {
      break
    }
    if (body.role === 'assistant' && body.blocks.some(isBotProseBlock)) {
      return item.itemId
    }
  }
  return null
}

function unverifiedTurnBody(body: AgentJournalItemBody): AgentJournalItemBody | null {
  if (body.kind === 'turn') {
    return { ...body, state: 'unverifiable' }
  }
  return body.kind === 'status' && body.turnLifecycle
    ? { ...body, turnLifecycle: { ...body.turnLifecycle, state: 'unverifiable' } }
    : null
}

/**
 * Tool calls still running when the last app quit, from their saved rows: a replay that no longer
 * reaches back to a call's start (the host let it go at its cap) still ends it under its own name.
 */
export function keptClaudeToolCalls(items: readonly AgentJournalRenderItem[]): ClaudeToolUse[] {
  return items.flatMap((item) =>
    item.body.kind === 'tool-call' && item.body.state === 'running' && item.body.callId
      ? [{ id: item.body.callId, name: item.body.name, input: item.body.input }]
      : []
  )
}

/** Background tasks still running when the last app quit, from their saved rows: a completion
 *  then finishes that row rather than one built from the notification alone. */
export function keptClaudeBackgroundTasks(
  items: readonly AgentJournalRenderItem[]
): ClaudeBackgroundTaskRow[] {
  return items.flatMap((item) => {
    const blocks = 'blocks' in item.body && Array.isArray(item.body.blocks) ? item.body.blocks : []
    // A restarted run's row carries its generation in its key (`…#<n>`); the first has none.
    const generation = Number(/#(\d+)$/.exec(item.itemId)?.[1] ?? 1)
    return blocks
      .filter(
        (block): block is NativeChatBackgroundTaskBlock =>
          block.type === 'background-task' && !isSettledBackgroundTaskState(block.state)
      )
      .map((block) => ({
        block: { ...block },
        lastSerialized: null,
        terminalNotificationReceived: false,
        generation,
        ...(block.parentToolUseId === undefined ? {} : { toolUseId: block.parentToolUseId })
      }))
  })
}

/** Each saved subagent's launching call, from its roster row (a self-named run is no launch). */
export function keptClaudeSubagentLaunches(
  items: readonly AgentJournalRenderItem[]
): Map<string, string> {
  const launches = new Map<string, string>()
  for (const item of items) {
    const blocks = 'blocks' in item.body && Array.isArray(item.body.blocks) ? item.body.blocks : []
    for (const block of blocks) {
      if (block.type === 'subagent' && block.run && block.run !== block.id) {
        launches.set(block.id, block.run)
      }
    }
  }
  return launches
}

export function adoptKeptClaudeWork(
  open: Pick<ClaudeOpenTurn, 'adoptKept'>,
  tools: Map<string, ClaudeToolUse>,
  kept: {
    turn: ClaudeCurrentTurn | null
    rootWordsReplyKey?: string | null
    tools: readonly ClaudeToolUse[]
    backgroundTasks: readonly ClaudeBackgroundTaskRow[]
    subagentLaunches: ReadonlyMap<string, string>
  },
  backgroundTasks: { rows: Map<string, ClaudeBackgroundTaskRow> },
  subagents: { adoptKept: (taskId: string, toolUseId: string) => void },
  toolOrigins?: { rememberTurn: (opened?: ClaudeCurrentTurn | null) => void }
): void {
  // Before any replayed or live frame of theirs, so each lands under its own subagent.
  for (const [taskId, toolUseId] of kept.subagentLaunches) {
    subagents.adoptKept(taskId, toolUseId)
  }
  for (const row of kept.backgroundTasks) {
    if (!backgroundTasks.rows.has(row.block.taskId)) {
      backgroundTasks.rows.set(row.block.taskId, row)
    }
  }
  if (kept.turn) {
    open.adoptKept(kept.turn, kept.rootWordsReplyKey)
    toolOrigins?.rememberTurn(kept.turn)
  }
  for (const tool of kept.tools) {
    if (!tools.has(tool.id)) {
      tools.set(tool.id, tool)
    }
  }
}
