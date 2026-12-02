/** From journal activity, one timer per worker watches for model or root tool silence. */
import { isRootAgentJournalItem } from '../../../../../shared/agent-session/journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import {
  hostJournal,
  readChatModelWaitItem,
  type ChatModelWaitItemReads,
  type ChatModelWaitJournal
} from './chat-model-wait-journal'
import {
  holdHostSleepWatch,
  hostSleptSince,
  markHostSleep,
  type HostSleepMark
} from '../../../../power/host-sleep-gap'
import {
  reportWorkerModelWait,
  WORKER_QUIET_TOOL_WAIT_MS,
  WORKER_MODEL_WAIT_MS,
  type WorkerModelWaitNotice
} from './worker-model-wait-report'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

export type { ChatModelWaitJournal } from './chat-model-wait-journal'

type RunningTool = { lastOutputAt: number; quietFrom: number; name: string }

type Watch = {
  turnKey: string
  /** The provider turn whose rows this watch last saw open. */
  turnId?: string
  /** Host clock at the last journal change that was not a retry row. */
  activityAt: number
  /** Root tool calls are quiet only until their next streamed output; a host sleep moves `quietFrom`. */
  tools: Map<string, RunningTool>
  /** Prompts wait on a person and are covered by the approval watch. */
  paused: Set<string>
  pausedAt?: number
  /** Items whose revisions never matter here (messages, reasoning, the turn row): no read needed. */
  plain: Set<string>
  /** Identity of each pending read and whether the item changed during it. */
  reading: ChatModelWaitItemReads
  lastRetry?: string
  retried: boolean
  /** Disposers for recorded stall entries owned by this watch. */
  clearStalls: Set<() => void>
  /** Taken when the timer was armed: a host sleep since then is no tool silence. */
  sleepMark?: HostSleepMark
  /** Held only while a tool runs without a pending approval or question. */
  releaseSleepWatch?: () => void
  reportedStretchKey?: string
  cancelTimer: () => void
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
    private readonly deps: WorkerTurnStopReportDeps,
    private readonly journal: ChatModelWaitJournal = hostJournal,
    private readonly setTimer: Timer = unrefTimer,
    private readonly now: () => number = Date.now
  ) {}

  /** A chat's working edge starts its watch, if a worker Dispatch is open on it; an idle edge ends
   *  it. An attention edge (a prompt waiting on a person) keeps it: the prompt row pauses it. */
  observe(sessionId: string, status: 'working' | 'attention' | 'idle' | null): void {
    if (status === 'attention') {
      return
    }
    if (status !== 'working') {
      this.end(sessionId)
      return
    }
    const db = this.deps.getDb()
    if (this.watches.has(sessionId) || !db || chatWorkerDispatches(sessionId, db).length === 0) {
      return
    }
    const startedAt = this.now()
    const watch: Watch = {
      turnKey: `${sessionId}:${startedAt}`,
      activityAt: startedAt,
      tools: new Map(),
      paused: new Set(),
      plain: new Set(),
      reading: new Map(),
      retried: false,
      clearStalls: new Set(),
      cancelTimer: () => {},
      unsubscribe: () => {}
    }
    this.watches.set(sessionId, watch)
    watch.unsubscribe = this.journal.observe(sessionId, (ids, removed) =>
      this.changed(sessionId, watch, ids, removed)
    )
    this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS)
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
      watch.reading.clear()
      this.clearWatchStalls(watch)
      watch.cancelTimer()
      watch.releaseSleepWatch?.()
      watch.unsubscribe()
    }
  }

  private clearWatchStalls(watch: Watch): void {
    if (watch.clearStalls.size === 0) {
      return
    }
    for (const clear of watch.clearStalls) {
      clear()
    }
    watch.clearStalls.clear()
  }

  private recordActivity(watch: Watch): void {
    watch.activityAt = this.now()
    watch.lastRetry = undefined
    this.clearWatchStalls(watch)
  }

  private changed(
    sessionId: string,
    watch: Watch,
    itemIds: readonly string[] | null,
    removed?: ReadonlySet<string>
  ): void {
    if (this.watches.get(sessionId) !== watch) {
      return
    }
    if (!itemIds) {
      watch.tools.clear()
      watch.paused.clear()
      syncSleepWatch(watch)
      watch.plain.clear()
      watch.reading.clear()
      this.recordActivity(watch)
      return
    }
    if (removed?.size) {
      for (const itemId of removed) {
        watch.tools.delete(itemId)
        watch.paused.delete(itemId)
        watch.plain.delete(itemId)
        watch.reading.delete(itemId)
      }
      this.recordActivity(watch)
      syncSleepWatch(watch)
    }
    for (const itemId of itemIds) {
      if (removed?.has(itemId)) {
        continue
      }
      const tool = watch.tools.get(itemId)
      if (tool) {
        // A streaming commit is progress even while its row read is pending.
        tool.quietFrom = tool.lastOutputAt = this.now()
        this.clearWatchStalls(watch)
      }
      if (watch.plain.has(itemId)) {
        this.recordActivity(watch)
        continue
      }
      const pending = watch.reading.get(itemId)
      if (pending) {
        // A tool streaming its output commits often: one read in flight, then one for the latest.
        pending.changed = true
      } else {
        readChatModelWaitItem(this.journal, sessionId, watch.reading, itemId, (item) =>
          this.classify(sessionId, watch, item)
        )
      }
    }
  }

  private classify(sessionId: string, watch: Watch, item: AgentJournalRenderItem): void {
    const { body, itemId } = item
    if (body.kind === 'status' && body.failure?.kind === 'providerRetrying') {
      watch.lastRetry = body.text
      // Until it is in mail: the same id makes a second try after a failed write no duplicate.
      watch.retried ||= this.report(sessionId, {
        kind: 'retrying',
        stretchKey: watch.turnKey,
        lastSeen: body.text
      })
      return
    }
    this.recordActivity(watch)
    // A queued follow-up runs as a new provider turn under the same working status.
    if (body.kind === 'turn' && body.state === 'running' && body.turnId !== watch.turnId) {
      if (watch.turnId !== undefined) {
        watch.turnKey = `${sessionId}:${watch.activityAt}`
        watch.retried = false
      }
      watch.turnId = body.turnId
    }
    if (body.kind === 'tool-call' && isRootAgentJournalItem(item)) {
      if (body.state === 'running') {
        const tool = watch.tools.get(itemId)
        if (tool) {
          tool.name = body.name
        } else {
          watch.tools.set(itemId, {
            lastOutputAt: watch.activityAt,
            quietFrom: watch.activityAt,
            name: body.name
          })
        }
      } else {
        watch.tools.delete(itemId)
      }
      syncSleepWatch(watch)
      return
    }
    if (body.kind === 'approval' || body.kind === 'question') {
      if (body.resolution.state === 'pending') {
        watch.paused.add(itemId)
      } else {
        watch.paused.delete(itemId)
      }
      syncSleepWatch(watch)
    } else if (body.kind !== 'tool-call') {
      watch.plain.add(itemId)
    }
  }

  private arm(sessionId: string, watch: Watch, delayMs: number): void {
    watch.sleepMark = markHostSleep(delayMs, this.now())
    watch.cancelTimer = this.setTimer(() => this.elapsed(sessionId, watch), delayMs)
  }

  private elapsed(sessionId: string, watch: Watch): void {
    if (this.watches.get(sessionId) !== watch) {
      return
    }
    const now = this.now()
    // Check before the paused rearm overwrites the sleep evidence.
    if (watch.tools.size > 0 && watch.sleepMark && hostSleptSince(watch.sleepMark, now)) {
      for (const tool of watch.tools.values()) {
        tool.quietFrom = now
      }
      this.clearWatchStalls(watch)
    }
    // A prompt has a person to answer it, and its dedicated watch already escalates it.
    if (watch.paused.size > 0) {
      this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS)
      return
    }
    let quietest: [string, RunningTool] | undefined
    for (const entry of watch.tools) {
      if (!quietest || entry[1].quietFrom < quietest[1].quietFrom) {
        quietest = entry
      }
    }
    const tool = quietest?.[1]
    const waited = now - (tool?.quietFrom ?? watch.activityAt)
    const limit = tool ? WORKER_QUIET_TOOL_WAIT_MS : WORKER_MODEL_WAIT_MS
    if (waited < limit) {
      this.arm(sessionId, watch, Math.min(limit - waited, WORKER_MODEL_WAIT_MS))
      return
    }
    const stretch = quietest ? `${quietest[0]}:${quietest[1].lastOutputAt}` : watch.activityAt
    const stretchKey = `${watch.turnKey}:${stretch}`
    // The same mail id lets us restore a cleared stall without waking the coordinator again.
    if (watch.reportedStretchKey !== stretchKey || watch.clearStalls.size === 0) {
      this.clearWatchStalls(watch)
      const sent = this.report(sessionId, {
        kind: tool ? 'tool-quiet' : 'waiting',
        stretchKey,
        waitedMs: waited,
        ...(tool ? { toolName: tool.name } : { lastSeen: watch.lastRetry }),
        onStallRecorded: (clear) => watch.clearStalls.add(clear)
      })
      watch.reportedStretchKey = sent ? stretchKey : watch.reportedStretchKey
    }
    this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS)
  }

  /** True once every open worker Dispatch on the chat has the notice in mail, or needs none. */
  private report(sessionId: string, notice: Omit<WorkerModelWaitNotice, 'from'>): boolean {
    try {
      const db = this.deps.getDb()
      if (!db) {
        return false
      }
      let sent = true
      for (const { dispatch, from } of chatWorkerDispatches(sessionId, db)) {
        sent =
          reportWorkerModelWait(db, { kind: 'local', dispatch }, { ...notice, from }, this.deps) &&
          sent
      }
      return sent
    } catch (error) {
      console.warn('[orchestration] chat model-wait report failed', sessionId, error)
      return false
    }
  }
}

function syncSleepWatch(watch: Watch): void {
  if (watch.paused.size > 0) {
    watch.pausedAt ??= watch.activityAt
  } else if (watch.pausedAt !== undefined) {
    // The sampler is off during approval, so exclude the entire paused interval.
    for (const tool of watch.tools.values()) {
      tool.quietFrom += Math.max(0, watch.activityAt - Math.max(watch.pausedAt, tool.quietFrom))
    }
    watch.pausedAt = undefined
  }
  if (watch.tools.size > 0 && watch.paused.size === 0) {
    watch.releaseSleepWatch ??= holdHostSleepWatch()
  } else {
    watch.releaseSleepWatch?.()
    watch.releaseSleepWatch = undefined
  }
}
