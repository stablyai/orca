import { isRootAgentJournalItem } from '#shared/agent-session/journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import { codexCollabRowAgentIds } from '#shared/agent-hook-listener/providers/codex/codex-collab-agent-tools'
import { AWAKE_CLOCK_SLEEP_GAP_MS, awakeNow } from '../../../../power/awake-clock'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import { hostJournal, type ChatModelWaitJournal } from './chat-model-wait-journal'
import {
  chatSleepEndAfter,
  clearChatWorkerModelWaitStalls,
  reportChatWorkerModelWaitElapsed,
  ChatWorkerRetryNote,
  type ChatWorkerModelWaitDeps,
  type ChatWorkerModelWaitReportState
} from './chat-worker-model-wait-report'
import { WORKER_MODEL_WAIT_MS, WORKER_QUIET_TOOL_WAIT_MS } from './worker-model-wait-report'

export type { ChatModelWaitJournal } from './chat-model-wait-journal'

type RunningTool = { name: string; waitingFor?: string[] }
type Watch = ChatWorkerModelWaitReportState & {
  turnKey: string
  turnItemId?: string
  /** When the silence began, by the wall clock and by the awake clock. */
  silentSince: number
  activityAt: number
  tools: Map<string, RunningTool>
  /** Running tools of child agents, by item id: their work is the turn's too. */
  childTools: Map<string, string>
  paused: Set<string>
  pausedAt?: number
  attention: boolean
  seeding: boolean
  toolsUnread?: boolean
  lastRetry?: string
  retry: ChatWorkerRetryNote
  earlyWaitingReported: boolean
  quietReported: boolean
  /** Silence, not the agent, ended the last turn: it may still be working. */
  endInferred?: boolean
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
    private readonly deps: ChatWorkerModelWaitDeps,
    private readonly journal: ChatModelWaitJournal = hostJournal,
    private readonly setTimer: Timer = unrefTimer,
    /** Silence counts only while the computer is awake: no agent shows activity while it sleeps. */
    private readonly now: () => number = awakeNow
  ) {}

  /** A chat's working edge starts its watch, if a worker Dispatch is open on it; an idle edge ends
   *  it, unless only silence ended the turn. An attention edge (a prompt waiting on a person) keeps
   *  it: the prompt row pauses it. */
  observe(sessionId: string, status: 'working' | 'attention' | 'idle' | null): void {
    const existing = this.watches.get(sessionId)
    if (status === 'attention') {
      if (existing && !existing.attention) {
        existing.attention = true
        clearChatWorkerModelWaitStalls(existing)
        this.schedule(sessionId, existing)
      }
      return
    }
    if (status !== 'working' && !(status === 'idle' && existing?.endInferred)) {
      this.end(sessionId)
      return
    }
    if (existing) {
      if (existing.attention) {
        existing.attention = false
        if (!hasRunningTools(existing)) {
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
      silentSince: Date.now(),
      tools: new Map(),
      childTools: new Map(),
      paused: new Set(),
      attention: false,
      seeding: false,
      retry: new ChatWorkerRetryNote(),
      earlyWaitingReported: false,
      quietReported: false,
      stopSuppressed: false,
      clearStalls: new Set(),
      end: () => this.end(sessionId),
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
          // Still reported as waiting, but an unread tool may be working, so never moved as hung.
          watch.toolsUnread = state === 'incomplete'
          watch.seeding = false
          this.schedule(sessionId, watch)
        }
      },
      // A child agent's running tool is work too, also after a reset or reattach.
      'any'
    )
    if (this.watches.get(sessionId) !== watch) {
      unsubscribe()
      return
    }
    // A busy agent's live retries are activity too, though its journal stays quiet.
    const stopRetries = this.journal.observeRetries?.(sessionId, () =>
      this.retried(sessionId, watch)
    )
    watch.unsubscribe = () => {
      stopRetries?.()
      unsubscribe()
    }
    this.schedule(sessionId, watch)
  }

  private retried(sessionId: string, watch: Watch): void {
    if (this.watches.get(sessionId) === watch) {
      // Clears any recorded stall, so a fallback move reads none.
      this.recordActivity(watch)
      this.schedule(sessionId, watch)
    }
  }

  dispose(): void {
    for (const sessionId of this.watches.keys()) {
      this.end(sessionId)
    }
  }

  /** Only silence ended its last turn: this watch, not a stop report, speaks for it. */
  turnEndInferred = (sessionId: string) => this.watches.get(sessionId)?.endInferred === true

  /** The chat's work is settled: its watch ends whatever edge comes next. */
  end(sessionId: string): void {
    const watch = this.watches.get(sessionId)
    if (watch) {
      this.watches.delete(sessionId)
      clearChatWorkerModelWaitStalls(watch)
      watch.retry.end()
      watch.cancelTimer?.()
      watch.unsubscribe()
    }
  }

  /** Starts the silence at a wall-clock time the computer has been awake since. */
  private silentFrom(watch: Watch, wallAt: number): void {
    watch.silentSince = wallAt
    watch.activityAt = this.now() - (Date.now() - wallAt)
  }

  private recordActivity(watch: Watch, workContinued = false): void {
    this.silentFrom(watch, Date.now())
    watch.lastRetry = undefined
    watch.earlyWaitingReported = false
    watch.quietReported = false
    watch.stopSuppressed &&= !workContinued
    clearChatWorkerModelWaitStalls(watch)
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
    const hadTools = hasRunningTools(watch)
    if (!items) {
      watch.seeding = true
      watch.turnItemId = undefined
      watch.turnKey = `${sessionId}:${this.now()}`
      watch.tools.clear()
      watch.childTools.clear()
      watch.paused.clear()
      watch.pausedAt = undefined
      watch.retry.end()
      watch.stopSuppressed = false
      this.recordActivity(watch)
    } else {
      for (const item of items) {
        const turn = readAgentJournalTurn(item.body)
        if (!turn || !isRootAgentJournalItem(item)) {
          continue
        }
        const endsTurn = item.itemId === watch.turnItemId || (watch.seeding && !watch.turnItemId)
        if (turn.state === 'running' && item.itemId !== watch.turnItemId) {
          watch.turnItemId = item.itemId
          watch.turnKey = `${sessionId}:${item.itemId}`
          watch.tools.clear()
          watch.retry.end()
          watch.stopSuppressed = false
          watch.endInferred = false
          this.recordActivity(watch)
        } else if (turn.state !== 'running' && endsTurn) {
          watch.turnItemId = undefined
          watch.tools.clear()
          watch.endInferred = turn.endInferred === true
          this.recordActivity(watch)
        }
      }
      for (const item of items) {
        this.classify(sessionId, watch, item)
      }
      for (const id of removed ?? []) {
        watch.paused.delete(id)
        watch.childTools.delete(id)
        if (id === watch.turnItemId) {
          watch.turnItemId = undefined
          watch.tools.clear()
        }
        if (watch.tools.delete(id) || watch.tools.size === 0) {
          this.recordActivity(watch)
        }
      }
    }
    if (hadTools && !hasRunningTools(watch)) {
      watch.cancelTimer?.()
      watch.cancelTimer = undefined
    }
    this.schedule(sessionId, watch)
  }

  private classify(sessionId: string, watch: Watch, item: AgentJournalRenderItem): void {
    const { body, itemId, turnScope, agentId } = item
    if (body.kind === 'tool-call' && !isRootAgentJournalItem(item)) {
      if (body.state === 'running') {
        if (!watch.childTools.has(itemId)) {
          // A started tool ends the stall, so a move queued for it leaves the worker running.
          clearChatWorkerModelWaitStalls(watch)
        }
        watch.childTools.set(itemId, body.name)
      } else if (watch.childTools.delete(itemId)) {
        // The quiet wait ran on the tool's clock; the model wait starts when it finishes.
        this.recordActivity(watch)
      }
    }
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
          this.recordActivity(watch, true)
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
      // A retrying provider is not a hung one, so a fallback move reads no stall.
      clearChatWorkerModelWaitStalls(watch)
      watch.retry.record(this.deps, sessionId, watch, watch.turnKey, body.text)
      return
    }
    if (body.kind === 'tool-call' && body.state === 'running') {
      if (body.name === 'wait_agent') {
        watch.tools.set(itemId, { name: body.name, waitingFor: codexCollabRowAgentIds(body.input) })
      } else if (watch.tools.get(itemId)?.name !== body.name) {
        watch.tools.set(itemId, { name: body.name })
      }
    }
    watch.retry.endIfAnswered(body)
    this.recordActivity(
      watch,
      (body.kind === 'message' && body.role === 'assistant') ||
        (body.kind === 'tool-call' && body.state === 'running')
    )
  }

  private schedule(sessionId: string, watch: Watch): void {
    if (this.watches.get(sessionId) !== watch) {
      return
    }
    if (watch.attention || watch.paused.size > 0) {
      watch.pausedAt ??= this.now()
    } else if (watch.pausedAt !== undefined) {
      this.silentFrom(watch, Date.now() - Math.max(0, watch.pausedAt - watch.activityAt))
      watch.pausedAt = undefined
    }
    if (watch.seeding || watch.pausedAt !== undefined) {
      watch.cancelTimer?.()
      watch.cancelTimer = undefined
    } else if (!watch.cancelTimer && !watch.quietReported && !watch.stopSuppressed) {
      const waited = this.now() - watch.activityAt
      this.arm(sessionId, watch, Math.max(0, this.waitLimit(watch) - waited))
    }
  }

  private waitLimit(watch: Watch): number {
    return hasRunningTools(watch) ? WORKER_QUIET_TOOL_WAIT_MS : WORKER_MODEL_WAIT_MS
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
    const sleepEnd = chatSleepEndAfter(this.deps, sessionId, watch.silentSince)
    if (sleepEnd !== undefined) {
      const now = Date.now()
      const computerSlept = now - watch.silentSince - (this.now() - watch.activityAt)
      // The agent's own sleep stood still with the computer, so its planned end is too early then.
      const plannedEnd = computerSlept > AWAKE_CLOCK_SLEEP_GAP_MS ? now : sleepEnd
      this.silentFrom(watch, Math.min(plannedEnd, now))
      clearChatWorkerModelWaitStalls(watch)
    }
    const waited = this.now() - watch.activityAt
    const remaining = this.waitLimit(watch) - waited
    if (remaining > 0) {
      this.arm(sessionId, watch, remaining)
      return
    }
    const tool = watch.tools.values().next().value?.name ?? watch.childTools.values().next().value
    reportChatWorkerModelWaitElapsed(this.deps, sessionId, watch, tool, waited)
    if (this.watches.get(sessionId) === watch && !watch.quietReported && !watch.stopSuppressed) {
      this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS)
    }
  }
}

function hasRunningTools(watch: Watch): boolean {
  return watch.tools.size > 0 || watch.childTools.size > 0
}
