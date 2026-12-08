import { isRootAgentJournalItem } from '../../../../../shared/agent-session/journal/agent-session-journal-producer'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem,
  AgentJournalToolCallItem
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { codexCollabRowAgentIds } from '../../../../../shared/agent-hook-listener/providers/codex/codex-collab-agent-tools'
import {
  backgroundTaskBlocks,
  isSettledBackgroundTaskState
} from '../../../../../shared/native-chat/input/task-lists/native-chat-background-task-row'
import {
  classifyWorkerWait,
  openTurnBackgroundCommandBlocksWorker,
  resolveCommandTimeoutMs,
  type WorkerWaitClassification,
  type WorkerWaitCommand
} from './worker-command-deadline-policy'

export type RunningChatTool = WorkerWaitCommand & { name: string; waitingFor?: string[] }

export type ChatWatchItemState = {
  agent?: string
  turnKey: string
  turnItemId?: string
  activityAt: number
  seededActivityAt?: number
  tools: Map<string, RunningChatTool>
  backgroundTasks: Map<string, WorkerWaitCommand>
  paused: Set<string>
  pausedAt?: number
  pausedMs: number
  seeding: boolean
  lastRetry?: string
  lastAssistantMessage?: string
  retried: boolean
  stopSuppressed: boolean
}

export type ChatWatchItemCallbacks = {
  now: () => number
  recordActivity: (workContinued?: boolean, at?: number) => void
  reportRetry: (stretchKey: string, text: string) => boolean
}

function readChatToolMeta(body: AgentJournalToolCallItem) {
  const input =
    typeof body.input === 'object' && body.input !== null && !Array.isArray(body.input)
      ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrowed to non-null non-array object.
        (body.input as Record<string, unknown>)
      : null
  const raw =
    input?.command ?? input?.CommandLine ?? input?.command_line ?? input?.commandLine ?? input?.cmd
  const command = typeof raw === 'string' && raw.trim() ? raw.trim() : undefined
  return {
    label: command ?? body.name,
    isDaemon: input?.isDaemon === true || input?.IsDaemon === true ? true : undefined,
    timeoutMs: resolveCommandTimeoutMs(input, command)
  }
}

function extractChatAssistantText(body: AgentJournalMessageItem): string | undefined {
  return (
    body.blocks
      .flatMap((b) => (b.type === 'text' ? [b.text] : []))
      .join('\n')
      .trim() || undefined
  )
}

export function classifyChatWatchWait(watch: {
  agent?: string
  turnKey: string
  activityAt: number
  tools: ReadonlyMap<string, RunningChatTool>
  backgroundTasks: ReadonlyMap<string, WorkerWaitCommand>
}): WorkerWaitClassification {
  const foregroundCommands = [...watch.tools.values()]
  const backgroundCommands = [...watch.backgroundTasks.values()]
  const blocking = [
    ...foregroundCommands.filter((c) => !c.isDaemon),
    ...(openTurnBackgroundCommandBlocksWorker(watch.agent)
      ? backgroundCommands.filter((c) => !c.isDaemon)
      : [])
  ]
  const activeIds = blocking.map((c) => c.id).sort()
  // Key command waits by durable command IDs so an in-turn steer opening a new turn keeps the same wait lineage.
  const waitAnchor = activeIds.length > 0 ? `cmd:${activeIds.join(',')}` : undefined
  return classifyWorkerWait({
    agent: watch.agent,
    turn: 'open',
    turnKey: watch.turnKey,
    waitStartedAt: watch.activityAt,
    waitAnchor,
    foregroundCommands,
    backgroundCommands
  })
}

function noteSeedTimestamp(watch: ChatWatchItemState, ts: number | undefined, now: () => number) {
  if (ts !== undefined && Number.isFinite(ts)) {
    const clamped = Math.min(ts, now())
    watch.seededActivityAt =
      watch.seededActivityAt === undefined ? clamped : Math.max(watch.seededActivityAt, clamped)
  }
}

export function applyChatWatchJournalBatch(
  sessionId: string,
  watch: ChatWatchItemState,
  items: readonly AgentJournalRenderItem[] | null,
  removed: readonly string[] | undefined,
  callbacks: ChatWatchItemCallbacks
): void {
  if (!items) {
    Object.assign(watch, {
      seeding: true,
      seededActivityAt: undefined,
      turnItemId: undefined,
      turnKey: `${sessionId}:${callbacks.now()}`,
      pausedAt: undefined,
      pausedMs: 0,
      lastAssistantMessage: undefined,
      retried: false,
      stopSuppressed: false
    })
    watch.tools.clear()
    watch.backgroundTasks.clear()
    watch.paused.clear()
    callbacks.recordActivity()
    return
  }
  for (const item of items) {
    const turn = readAgentJournalTurn(item.body)
    if (!turn || !isRootAgentJournalItem(item)) {
      continue
    }
    if (turn.state === 'running' && item.itemId !== watch.turnItemId) {
      watch.turnItemId = item.itemId
      watch.turnKey = `${sessionId}:${item.itemId}`
      watch.tools.clear()
      watch.lastAssistantMessage = undefined
      watch.retried = false
      watch.stopSuppressed = false
      if (watch.seeding) {
        noteSeedTimestamp(watch, item.observedAt, callbacks.now)
      } else {
        callbacks.recordActivity()
      }
    } else if (turn.state !== 'running' && item.itemId === watch.turnItemId) {
      watch.turnItemId = undefined
      watch.tools.clear()
      if (!watch.seeding) {
        callbacks.recordActivity()
      }
    }
  }
  for (const item of items) {
    classifyChatWatchItem(watch, item, callbacks)
  }
  for (const id of removed ?? []) {
    watch.paused.delete(id)
    if (id === watch.turnItemId) {
      watch.turnItemId = undefined
      watch.tools.clear()
    }
    if (watch.tools.delete(id) && !watch.seeding && classifyChatWatchWait(watch).kind === 'model') {
      callbacks.recordActivity()
    }
  }
}

function classifyChatWatchItem(
  watch: ChatWatchItemState,
  item: AgentJournalRenderItem,
  callbacks: ChatWatchItemCallbacks
) {
  const { body, itemId, turnScope, agentId } = item
  const inTurn = turnScope?.kind !== 'turn' || turnScope.turnItemId === watch.turnItemId
  if (inTurn && (body.kind !== 'tool-call' || body.state !== 'running')) {
    watch.tools.delete(itemId)
  }
  if (body.kind === 'approval' || body.kind === 'question') {
    if (body.resolution.state !== 'pending') {
      watch.paused.delete(itemId)
    } else if (inTurn) {
      watch.paused.add(itemId)
    }
    if (!watch.seeding && inTurn && classifyChatWatchWait(watch).kind === 'model') {
      callbacks.recordActivity()
    }
    return
  }
  if (!isRootAgentJournalItem(item)) {
    if (!watch.seeding) {
      const matchesTool = [...watch.tools.values()].some(
        (t) =>
          (inTurn && t.name !== 'wait_agent' && !t.waitingFor) ||
          (agentId && t.waitingFor?.includes(agentId))
      )
      if (matchesTool) {
        callbacks.recordActivity(true)
      } else if (inTurn && classifyChatWatchWait(watch).kind === 'model') {
        callbacks.recordActivity()
      }
    }
    return
  }
  if (body.kind === 'message') {
    classifyChatRootMessage(watch, item, inTurn, callbacks)
    return
  }
  if (!inTurn) {
    return
  }
  if (body.kind === 'status' && body.failure?.kind === 'providerRetrying') {
    watch.lastRetry = body.text
    watch.retried ||= callbacks.reportRetry(watch.turnKey, body.text)
    return
  }
  if (body.kind === 'tool-call' && body.state === 'running') {
    const existing = watch.tools.get(itemId)
    const { label, isDaemon, timeoutMs } = readChatToolMeta(body)
    const waitingFor = body.name === 'wait_agent' ? codexCollabRowAgentIds(body.input) : undefined
    const startedAt = existing?.startedAt ?? (watch.seeding ? item.observedAt : callbacks.now())
    watch.tools.set(itemId, {
      id: itemId,
      name: body.name,
      label,
      ...(isDaemon ? { isDaemon: true } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(waitingFor ? { waitingFor } : {}),
      startedAt
    })
    if (watch.seeding && !isDaemon) {
      noteSeedTimestamp(watch, startedAt, callbacks.now)
    } else if (!watch.seeding && !existing) {
      callbacks.recordActivity(true)
    } else if (!watch.seeding) {
      watch.stopSuppressed = false
    }
    return
  }
  if (!watch.seeding && classifyChatWatchWait(watch).kind === 'model') {
    callbacks.recordActivity()
  }
}

function classifyChatRootMessage(
  watch: ChatWatchItemState,
  item: AgentJournalRenderItem,
  inTurn: boolean,
  callbacks: ChatWatchItemCallbacks
): void {
  if (item.body.kind !== 'message') {
    return
  }
  const tasks = backgroundTaskBlocks(item.body.blocks)
  if (tasks.length > 0) {
    let addedBlocking = false
    const blocks = openTurnBackgroundCommandBlocksWorker(watch.agent)
    for (const block of tasks) {
      if (isSettledBackgroundTaskState(block.state) || block.kind !== 'command') {
        watch.backgroundTasks.delete(block.taskId)
        continue
      }
      const existing = watch.backgroundTasks.get(block.taskId)
      const startedAt = existing?.startedAt ?? block.startedAt ?? item.observedAt
      const timeoutMs = block.timeoutMs ?? resolveCommandTimeoutMs(undefined, block.label)
      watch.backgroundTasks.set(block.taskId, {
        id: `bg:${block.taskId}`,
        label: block.label || block.taskId,
        ...(block.isDaemon ? { isDaemon: true } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        startedAt
      })
      if (blocks && !block.isDaemon) {
        if (watch.seeding) {
          noteSeedTimestamp(watch, startedAt, callbacks.now)
        } else if (!existing) {
          addedBlocking = true
        }
      }
    }
    if (addedBlocking) {
      callbacks.recordActivity(true)
    }
    return
  }
  if (!inTurn) {
    return
  }
  if (item.body.role === 'assistant') {
    const text = extractChatAssistantText(item.body)
    if (text) {
      watch.lastAssistantMessage = text
    }
    if (!watch.seeding) {
      callbacks.recordActivity(true)
    }
    return
  }
  if (!watch.seeding && classifyChatWatchWait(watch).kind === 'model') {
    callbacks.recordActivity()
  }
}
