import { isRootAgentJournalItem } from '../../../../../shared/agent-session/journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '../../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { codexCollabRowAgentIds } from '../../../../../shared/agent-hook-listener/providers/codex/codex-collab-agent-tools'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import { hostJournal, type ChatModelWaitJournal } from './chat-model-wait-journal'
import {
  reportWorkerModelWait,
  WORKER_MODEL_WAIT_MS,
  WORKER_QUIET_TOOL_WAIT_MS,
  type WorkerModelWaitNotice
} from './worker-model-wait-report'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

export type { ChatModelWaitJournal } from './chat-model-wait-journal'

type RunningTool = { name: string; waitingFor?: string[] }
type Watch = {
  turnKey: string
  turnItemId?: string
  activityAt: number
  tools: Map<string, RunningTool>
  paused: Set<string>
  pausedAt?: number
  attention: boolean
  seeding: boolean
  lastRetry?: string
  retried: boolean
  quietReported: boolean
  stopSuppressed: boolean
  clearStalls: Set<() => void>
  cancelTimer?: () => void
  unsubscribe: () => void
}

type Timer = (run: () => void, delayMs: number) => () => void

const unrefTimer: Timer = (run, delayMs) => {
  const timer = setTimeout(run, delayMs)
  timer.unref?.()
  return () => clearTimeout(timer)
}

export class ChatWorkerModelWait {
  private readonly watches = new Map<string, Watch>()

  constructor(
    private readonly deps: WorkerTurnStopReportDeps & {
      isWaitingForQuestion?: (dispatchId: string) => boolean
    },
    private readonly journal: ChatModelWaitJournal = hostJournal,
    private readonly setTimer: Timer = unrefTimer,
    private readonly now: () => number = Date.now
  ) {}

  /** A chat's working edge starts its watch, if a worker Dispatch is open on it; an idle edge ends
   *  it. An attention edge (a prompt waiting on a person) keeps it: the prompt row pauses it. */
  observe(sessionId: string, status: 'working' | 'attention' | 'idle' | null): void {
    const existing = this.watches.get(sessionId)
    if (status === 'attention') {
      if (existing && !existing.attention) {
        existing.attention = true
        this.clearWatchStalls(existing)
        this.schedule(sessionId, existing)
      }
      return
    }
    if (status !== 'working') {
      this.end(sessionId)
      return
    }
    if (existing) {
      if (existing.attention) {
        existing.attention = false
        if (existing.tools.size === 0) {
          this.recordActivity(existing)
        }
        this.schedule(sessionId, existing)
      }
      return
    }
    const db = this.deps.getDb()
    if (!db || chatWorkerDispatches(sessionId, db).length === 0) {
      return
    }
    const startedAt = this.now()
    const watch: Watch = {
      turnKey: `${sessionId}:${startedAt}`,
      activityAt: startedAt,
      tools: new Map(),
      paused: new Set(),
      attention: false,
      seeding: false,
      retried: false,
      quietReported: false,
      stopSuppressed: false,
      clearStalls: new Set(),
      unsubscribe: () => {}
    }
    this.watches.set(sessionId, watch)
    const unsubscribe = this.journal.observe(
      sessionId,
      (items, removed) => this.changed(sessionId, watch, items, removed),
      (state) => {
        if (state === 'ended') {
          this.end(sessionId)
        } else {
          watch.seeding = false
          this.schedule(sessionId, watch)
        }
      }
    )
    if (this.watches.get(sessionId) !== watch) {
      unsubscribe()
      return
    }
    watch.unsubscribe = unsubscribe
    this.schedule(sessionId, watch)
  }

  dispose(): void {
    for (const sessionId of this.watches.keys()) {
      this.end(sessionId)
    }
  }

  /** The chat's work is settled: its watch ends whatever edge comes next. */
  end(sessionId: string): void {
    const watch = this.watches.get(sessionId)
    if (watch) {
      this.watches.delete(sessionId)
      this.clearWatchStalls(watch)
      watch.cancelTimer?.()
      watch.unsubscribe()
    }
  }

  private clearWatchStalls(watch: Watch): void {
    for (const clear of watch.clearStalls) {
      clear()
    }
    watch.clearStalls.clear()
  }

  private recordActivity(watch: Watch): void {
    watch.activityAt = this.now()
    watch.lastRetry = undefined
    watch.quietReported = false
    this.clearWatchStalls(watch)
  }

  private changed(
    sessionId: string,
    watch: Watch,
    items: readonly AgentJournalRenderItem[] | null,
    removed?: readonly string[]
  ): void {
    if (this.watches.get(sessionId) !== watch) {
      return
    }
    if (!items) {
      watch.seeding = true
      watch.turnItemId = undefined
      watch.turnKey = `${sessionId}:${this.now()}`
      watch.tools.clear()
      watch.paused.clear()
      watch.pausedAt = undefined
      watch.retried = false
      watch.stopSuppressed = false
      this.recordActivity(watch)
    } else {
      for (const item of items) {
        const turn = readAgentJournalTurn(item.body)
        if (!turn || !isRootAgentJournalItem(item)) {
          continue
        }
        if (turn.state === 'running' && item.itemId !== watch.turnItemId) {
          watch.turnItemId = item.itemId
          watch.turnKey = `${sessionId}:${item.itemId}`
          watch.tools.clear()
          watch.retried = false
          watch.stopSuppressed = false
          this.recordActivity(watch)
        } else if (turn.state !== 'running' && item.itemId === watch.turnItemId) {
          watch.turnItemId = undefined
          watch.tools.clear()
          this.recordActivity(watch)
        }
      }
      for (const item of items) {
        this.classify(sessionId, watch, item)
      }
      for (const id of removed ?? []) {
        watch.paused.delete(id)
        if (id === watch.turnItemId) {
          watch.turnItemId = undefined
          watch.tools.clear()
        }
        if (watch.tools.delete(id) || watch.tools.size === 0) {
          this.recordActivity(watch)
        }
      }
    }
    this.schedule(sessionId, watch)
  }

  private classify(sessionId: string, watch: Watch, item: AgentJournalRenderItem): void {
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
      if (inTurn && watch.tools.size === 0) {
        this.recordActivity(watch)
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
          this.recordActivity(watch)
          return
        }
      }
      if (inTurn && watch.tools.size === 0) {
        this.recordActivity(watch)
      }
      return
    }
    if (!inTurn) {
      return
    }
    if (body.kind === 'status' && body.failure?.kind === 'providerRetrying') {
      watch.lastRetry = body.text
      watch.retried ||= this.report(sessionId, watch, {
        kind: 'retrying',
        stretchKey: watch.turnKey,
        lastSeen: body.text
      })
      return
    }
    if (body.kind === 'tool-call' && body.state === 'running') {
      if (body.name === 'wait_agent') {
        watch.tools.set(itemId, {
          name: body.name,
          waitingFor: codexCollabRowAgentIds(body.input)
        })
      } else if (watch.tools.get(itemId)?.name !== body.name) {
        watch.tools.set(itemId, { name: body.name })
      }
    }
    this.recordActivity(watch)
  }

  private schedule(sessionId: string, watch: Watch): void {
    if (this.watches.get(sessionId) !== watch) {
      return
    }
    if (watch.attention || watch.paused.size > 0) {
      watch.pausedAt ??= this.now()
    } else if (watch.pausedAt !== undefined) {
      watch.activityAt += this.now() - Math.max(watch.pausedAt, watch.activityAt)
      watch.pausedAt = undefined
    }
    if (watch.seeding || watch.pausedAt !== undefined) {
      watch.cancelTimer?.()
      watch.cancelTimer = undefined
    } else if (!watch.cancelTimer && !watch.quietReported && !watch.stopSuppressed) {
      this.arm(
        sessionId,
        watch,
        Math.max(0, this.waitLimit(watch) - (this.now() - watch.activityAt))
      )
    }
  }

  private waitLimit(watch: Watch): number {
    return watch.tools.size > 0 ? WORKER_QUIET_TOOL_WAIT_MS : WORKER_MODEL_WAIT_MS
  }

  private arm(sessionId: string, watch: Watch, delayMs: number): void {
    watch.cancelTimer?.()
    watch.cancelTimer = this.setTimer(() => {
      watch.cancelTimer = undefined
      this.elapsed(sessionId, watch)
    }, delayMs)
  }

  private elapsed(sessionId: string, watch: Watch): void {
    if (this.watches.get(sessionId) !== watch) {
      return
    }
    const waited = this.now() - watch.activityAt
    const remaining = this.waitLimit(watch) - waited
    if (remaining > 0) {
      this.arm(sessionId, watch, remaining)
      return
    }
    const tool = watch.tools.values().next().value
    this.clearWatchStalls(watch)
    const sent = this.report(sessionId, watch, {
      kind: tool ? 'tool-quiet' : 'waiting',
      stretchKey: `${watch.turnKey}:${watch.activityAt}`,
      waitedMs: waited,
      ...(tool ? { toolName: tool.name } : { lastSeen: watch.lastRetry }),
      onStallRecorded: (clear) => watch.clearStalls.add(clear)
    })
    watch.quietReported = !!tool && sent
    if (this.watches.get(sessionId) === watch && !watch.quietReported && !watch.stopSuppressed) {
      this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS)
    }
  }

  private report(
    sessionId: string,
    watch: Watch,
    notice: Omit<WorkerModelWaitNotice, 'from'>
  ): boolean {
    if (watch.stopSuppressed) {
      return false
    }
    try {
      const db = this.deps.getDb()
      const owners = db ? chatWorkerDispatches(sessionId, db) : []
      if (!db || owners.length === 0) {
        this.end(sessionId)
        return false
      }
      const paused =
        notice.kind === 'tool-quiet' &&
        owners.some(
          ({ dispatch }) =>
            this.deps.isWaitingForMail(`dispatch:${dispatch.id}`) ||
            this.deps.isWaitingForQuestion?.(dispatch.id)
        )
      let sent = true
      let stopping = 0
      for (const { dispatch, from } of owners) {
        const result = reportWorkerModelWait(
          db,
          { kind: 'local', dispatch },
          { ...notice, from },
          this.deps,
          paused
        )
        if (result === 'stopping') {
          stopping++
        } else {
          sent &&= result
        }
      }
      watch.stopSuppressed = stopping === owners.length
      return sent && !watch.stopSuppressed
    } catch (error) {
      console.warn('[orchestration] chat model-wait report failed', sessionId, error)
      return false
    }
  }
}
