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
  | { kind: 'turn'; turn: ClaudeCurrentTurn }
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
    turn: {
      sessionId: providerSessionId,
      turnId: turn.turnId,
      startedAt: turn.startedAt,
      ...(turn.requestedAt !== undefined ? { requestedAt: turn.requestedAt } : {}),
      userItemId: turn.userItemId ?? running.itemId
    }
  }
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

export type KeptClaudeSourceBlock = {
  sessionId: string
  messageId: string
  index: number
  kind: 'text' | 'thinking'
  text: string
  /** Subagent owner id; null for root-agent rows (scoped to the adopted kept turn). */
  agentId: string | null
  /** Launching call ref when known, so a subagent's replay claim cannot be taken by a sibling. */
  providerParentRef: string | null
}

function sourceBlockText(
  body: AgentJournalItemBody
): { kind: 'text' | 'thinking'; text: string } | null {
  if (
    body.kind !== 'message' ||
    (body.role !== 'assistant' && body.role !== 'reasoning') ||
    body.state !== 'running'
  ) {
    return null
  }
  const text = body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('')
  return text.trimStart().length > 0
    ? { kind: body.role === 'reasoning' ? 'thinking' : 'text', text }
    : null
}

/**
 * Unfollowed still-running `block:<id>:<index>` rows at the tail of the adopted kept turn (or an
 * open subagent). Completed or followed rows are never eligible for in-place replay overwrite.
 */
export function keptClaudeSourceBlocks(
  items: readonly AgentJournalRenderItem[],
  turn: ClaudeCurrentTurn | null
): KeptClaudeSourceBlock[] {
  const turnItemId = turn
    ? agentJournalItemKey(claudeTurnLifecycleIdentity(turn.sessionId, turn.turnId))
    : null
  const openByScope = new Map<
    string,
    { messageId: string; maxIndex: number; blocks: KeptClaudeSourceBlock[] }
  >()
  for (const item of items) {
    const scope = item.agentId ?? ''
    const identity = parseAgentJournalItemKey(item.itemId)
    const content = sourceBlockText(item.body)
    if (identity?.provider === 'claude' && identity.uuid.startsWith('block:') && content) {
      const lastColon = identity.uuid.lastIndexOf(':')
      const messageId =
        lastColon > 'block:'.length ? identity.uuid.slice('block:'.length, lastColon) : ''
      const index = Number(identity.uuid.slice(lastColon + 1))
      const inScope =
        scope !== '' ||
        (turnItemId !== null &&
          item.turnScope?.kind === 'turn' &&
          item.turnScope.turnItemId === turnItemId)
      if (messageId && Number.isInteger(index) && index >= 0 && inScope) {
        const entry: KeptClaudeSourceBlock = {
          sessionId: identity.sessionId,
          messageId,
          index,
          kind: content.kind,
          text: content.text,
          agentId: item.agentId ?? null,
          providerParentRef: item.providerParentRef ?? null
        }
        const current = openByScope.get(scope)
        if (current && current.messageId === messageId && index > current.maxIndex) {
          current.maxIndex = index
          current.blocks.push(entry)
        } else {
          openByScope.set(scope, { messageId, maxIndex: index, blocks: [entry] })
        }
        continue
      }
    }
    openByScope.delete(scope)
  }
  return [...openByScope.values()].flatMap((entry) => entry.blocks)
}

/** Matches kept-turn tail blocks against a replayed final frame's exact owner and text prefix. */
export function indexKeptClaudeSourceBlocks(
  sourceBlocks: readonly KeptClaudeSourceBlock[]
): Map<string, KeptClaudeSourceBlock[]> {
  const byKey = new Map<string, KeptClaudeSourceBlock[]>()
  for (const entry of sourceBlocks) {
    const key = `${entry.sessionId}\u0000${entry.messageId}\u0000${entry.index}\u0000${entry.kind}`
    const list = byKey.get(key) ?? []
    list.push(entry)
    byKey.set(key, list)
  }
  return byKey
}

export function claimKeptClaudeSourceBlock(
  indexed: Map<string, KeptClaudeSourceBlock[]>,
  input: {
    adoptedTurnId: string | null
    currentTurnId: string | null
    kind: 'text' | 'thinking'
    sessionId: string
    messageId: string
    index: number
    parentToolUseId: string | null
    incomingAgentId: string | null
    finalText: string
  }
): boolean {
  const key = `${input.sessionId}\u0000${input.messageId}\u0000${input.index}\u0000${input.kind}`
  const candidates = indexed.get(key)
  if (!candidates || candidates.length === 0) {
    return false
  }
  const matched = candidates.findIndex((saved) => {
    if (saved.agentId === null) {
      if (
        input.parentToolUseId !== null ||
        !input.adoptedTurnId ||
        input.currentTurnId !== input.adoptedTurnId
      ) {
        return false
      }
    } else {
      const ownerMatches =
        saved.providerParentRef !== null
          ? saved.providerParentRef === input.parentToolUseId
          : input.incomingAgentId === saved.agentId
      if (input.parentToolUseId === null || !ownerMatches) {
        return false
      }
    }
    const prefix = saved.text.trimStart()
    return prefix.length > 0 && input.finalText.trimStart().startsWith(prefix)
  })
  if (matched === -1) {
    return false
  }
  candidates.splice(matched, 1)
  if (candidates.length === 0) {
    indexed.delete(key)
  }
  return true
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
    tools: readonly ClaudeToolUse[]
    backgroundTasks: readonly ClaudeBackgroundTaskRow[]
    subagentLaunches: ReadonlyMap<string, string>
  },
  backgroundTasks: { rows: Map<string, ClaudeBackgroundTaskRow> },
  subagents: { adoptKept: (taskId: string, toolUseId: string) => void }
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
    open.adoptKept(kept.turn)
  }
  for (const tool of kept.tools) {
    if (!tools.has(tool.id)) {
      tools.set(tool.id, tool)
    }
  }
}
