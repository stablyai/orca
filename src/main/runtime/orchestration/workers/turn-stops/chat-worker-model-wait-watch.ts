import { isRootAgentJournalItem } from '../../../../../shared/agent-session/journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { codexCollabRowAgentIds } from '../../../../../shared/agent-hook-listener/providers/codex/codex-collab-agent-tools'
import {
  clearChatWorkerModelWaitStalls,
  reportChatWorkerModelWait,
  type ChatWorkerModelWaitDeps,
  type ChatWorkerModelWaitReportState
} from './chat-worker-model-wait-report'

// Intentional reactive wait/timer tools produce no streaming output while parked.
const PASSIVE_WAIT_TOOLS = new Set(['schedule', 'swarm_wait'])

export type RunningTool = { name: string; waitingFor?: string[] }

export type ChatWorkerModelWaitWatch = ChatWorkerModelWaitReportState & {
  turnKey: string
  turnItemId?: string
  /** A root turn finished and no newer root turn is running yet (e.g. monitoring background work). */
  turnEnded: boolean
  activityAt: number
  tools: Map<string, RunningTool>
  passiveWaitTools: Set<string>
  paused: Set<string>
  pausedAt?: number
  attention: boolean
  seeding: boolean
  lastRetry?: string
  retried: boolean
  earlyWaitingReported: boolean
  quietReported: boolean
  cancelTimer?: () => void
  unsubscribe: () => void
}

export function createModelWaitWatch(
  sessionId: string,
  startedAt: number,
  end: () => void
): ChatWorkerModelWaitWatch {
  return {
    turnKey: `${sessionId}:${startedAt}`,
    turnEnded: false,
    activityAt: startedAt,
    tools: new Map(),
    passiveWaitTools: new Set(),
    paused: new Set(),
    attention: false,
    seeding: false,
    retried: false,
    earlyWaitingReported: false,
    quietReported: false,
    stopSuppressed: false,
    clearStalls: new Set(),
    end,
    unsubscribe: () => {}
  }
}

export function recordModelWaitActivity(
  watch: ChatWorkerModelWaitWatch,
  now: number,
  workContinued = false
): void {
  watch.activityAt = now
  watch.lastRetry = undefined
  watch.earlyWaitingReported = false
  watch.quietReported = false
  watch.stopSuppressed &&= !workContinued
  clearChatWorkerModelWaitStalls(watch)
}

export function isWatchPassivelyResting(
  deps: ChatWorkerModelWaitDeps,
  sessionId: string,
  watch: ChatWorkerModelWaitWatch
): boolean {
  if (watch.tools.size > 0) {
    return false
  }
  return (
    watch.turnEnded ||
    watch.passiveWaitTools.size > 0 ||
    (watch.turnItemId === undefined && deps.chatWaitsOnBackground?.(sessionId) === true)
  )
}

export function applyModelWaitJournalChange(
  deps: ChatWorkerModelWaitDeps,
  sessionId: string,
  watch: ChatWorkerModelWaitWatch,
  items: readonly AgentJournalRenderItem[] | null,
  removed: readonly string[] | undefined,
  now: () => number
): void {
  if (!items) {
    watch.seeding = true
    watch.turnItemId = undefined
    watch.turnEnded = false
    watch.turnKey = `${sessionId}:${now()}`
    watch.tools.clear()
    watch.passiveWaitTools.clear()
    watch.paused.clear()
    watch.pausedAt = undefined
    watch.retried = false
    watch.stopSuppressed = false
    recordModelWaitActivity(watch, now())
    return
  }
  for (const item of items) {
    const turn = readAgentJournalTurn(item.body)
    if (!turn || !isRootAgentJournalItem(item)) {
      continue
    }
    if (turn.state === 'running' && item.itemId !== watch.turnItemId) {
      watch.turnItemId = item.itemId
      watch.turnEnded = false
      watch.turnKey = `${sessionId}:${item.itemId}`
      watch.tools.clear()
      watch.passiveWaitTools.clear()
      watch.retried = false
      watch.stopSuppressed = false
      recordModelWaitActivity(watch, now())
    } else if (
      turn.state !== 'running' &&
      (item.itemId === watch.turnItemId || watch.turnItemId === undefined)
    ) {
      watch.turnItemId = undefined
      watch.turnEnded = true
      watch.tools.clear()
      watch.passiveWaitTools.clear()
      recordModelWaitActivity(watch, now())
    }
  }
  for (const item of items) {
    classifyModelWaitItem(deps, sessionId, watch, item, now)
  }
  for (const id of removed ?? []) {
    watch.paused.delete(id)
    if (id === watch.turnItemId) {
      watch.turnItemId = undefined
      watch.turnEnded = true
      watch.tools.clear()
      watch.passiveWaitTools.clear()
    }
    const removedTool = watch.tools.delete(id)
    const removedPassive = watch.passiveWaitTools.delete(id)
    if (removedTool || removedPassive || watch.tools.size === 0) {
      recordModelWaitActivity(watch, now())
    }
  }
}

function classifyModelWaitItem(
  deps: ChatWorkerModelWaitDeps,
  sessionId: string,
  watch: ChatWorkerModelWaitWatch,
  item: AgentJournalRenderItem,
  now: () => number
): void {
  const { body, itemId, turnScope, agentId } = item
  const inTurn = turnScope?.kind !== 'turn' || turnScope.turnItemId === watch.turnItemId
  if (inTurn && (body.kind !== 'tool-call' || body.state !== 'running')) {
    watch.tools.delete(itemId)
    watch.passiveWaitTools.delete(itemId)
  }
  if (body.kind === 'approval' || body.kind === 'question') {
    if (body.resolution.state !== 'pending') {
      watch.paused.delete(itemId)
    } else if (inTurn) {
      watch.paused.add(itemId)
    }
    if (inTurn && watch.tools.size === 0) {
      recordModelWaitActivity(watch, now())
    }
    return
  }
  if (!isRootAgentJournalItem(item)) {
    // A Codex wait can make progress in another turn, but only through a helper it names.
    for (const tool of watch.tools.values()) {
      if (
        (inTurn && tool.name !== 'wait_agent') ||
        (agentId && tool.waitingFor?.includes(agentId))
      ) {
        recordModelWaitActivity(watch, now(), true)
        return
      }
    }
    if (inTurn && watch.tools.size === 0) {
      recordModelWaitActivity(watch, now())
    }
    return
  }
  if (!inTurn) {
    return
  }
  if (body.kind === 'status' && body.failure?.kind === 'providerRetrying') {
    watch.lastRetry = body.text
    watch.retried ||= reportChatWorkerModelWait(deps, sessionId, watch, {
      kind: 'retrying',
      stretchKey: watch.turnKey,
      lastSeen: body.text
    })
    return
  }
  if (body.kind === 'tool-call' && body.state === 'running') {
    if (PASSIVE_WAIT_TOOLS.has(body.name)) {
      watch.tools.delete(itemId)
      watch.passiveWaitTools.add(itemId)
    } else if (body.name === 'wait_agent') {
      watch.passiveWaitTools.delete(itemId)
      watch.tools.set(itemId, {
        name: body.name,
        waitingFor: codexCollabRowAgentIds(body.input)
      })
    } else if (watch.tools.get(itemId)?.name !== body.name) {
      watch.passiveWaitTools.delete(itemId)
      watch.tools.set(itemId, { name: body.name })
    }
  }
  recordModelWaitActivity(
    watch,
    now(),
    (body.kind === 'message' && body.role === 'assistant') ||
      (body.kind === 'tool-call' && body.state === 'running')
  )
}
