/** Chat workers whose turn is open but whose model is not answering. Each working chat worker has one
 *  journal subscription and one timer. Every journal change restarts the stopwatch except a retry row,
 *  so a retry still going is waiting too; a running root tool call, or a prompt waiting on a person,
 *  pauses it. When the timer fires only the journal's head is read: the changes already said what is
 *  open. A wait whose last change was a finished root tool call is a stall, told once per that call;
 *  a wait already told at the same head (a watch begun after an Orca restart) is not told again. */
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalCursor } from '../../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionLatestTurn } from '../../../../../shared/agent-session/agent-session-wire'
import { isRootAgentJournalItem } from '../../../../../shared/agent-session/journal/agent-session-journal-producer'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { modelWaitToldAtHead } from '../../db/messages/model-wait-told'
import { chatWorkerDispatches } from './chat-worker-error-escalation'
import { journalRowAfter, journalRowRef, type JournalRowRef } from './journal-row-ref'
import {
  reportWorkerModelWait,
  WORKER_MODEL_WAIT_MS,
  type WorkerModelWaitNotice
} from './worker-model-wait-report'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

export type ChatModelWaitJournal = {
  /** Calls `onItems` with the ids each commit changed, or null when the journal was replaced
   *  (nothing seen before still holds); returns the unsubscribe. */
  observe: (sessionId: string, onItems: (itemIds: readonly string[] | null) => void) => () => void
  item: (sessionId: string, itemId: string) => Promise<AgentJournalRenderItem | null>
  /** Where the journal stands (any write moves it), and its latest turn. */
  head: (sessionId: string) => Promise<ChatJournalHead | null>
}

export type ChatJournalHead = {
  cursor: AgentJournalCursor | null
  latestTurn: AgentSessionLatestTurn | null
}

const hostJournal: ChatModelWaitJournal = {
  observe: (sessionId, onItems) => {
    const host = getStructuredAgentSessionHost()
    if (!host) {
      return () => {}
    }
    return host.observeConversationPublications(sessionId, {
      next: (publication) => {
        if (publication.kind === 'reset') {
          onItems(null)
          return
        }
        const ids = publication.commit?.items.flatMap((item) => (item.deleted ? [] : [item.itemId]))
        if (ids?.length) {
          onItems(ids)
        }
      },
      error: (error) =>
        console.warn('[orchestration] chat model-wait watch failed', sessionId, error)
    })
  },
  // The host's item read serves any item, not only approvals.
  item: async (sessionId, itemId) =>
    (await getStructuredAgentSessionHost()?.approvalPrompt(sessionId, itemId)) ?? null,
  head: async (sessionId) =>
    (await getStructuredAgentSessionHost()?.reads.journalHead(sessionId)) ?? null
}

type Watch = {
  turnKey: string
  /** The provider turn whose rows this watch last saw open. */
  turnId?: string
  /** Host clock at the last journal change that was not a retry row. */
  activityAt: number
  /** Root tool calls running and prompts waiting on a person: the model is not what is awaited. */
  paused: Set<string>
  /** Items whose revisions never matter here (messages, reasoning, the turn row): no read needed.
   *  True for model output; false for a turn or status row (a context-usage update), which
   *  restarts the stopwatch but doesn't end a stall after a tool call. */
  plain: Map<string, boolean>
  /** Items being read; true when a change landed meanwhile and the read must run again. */
  reading: Map<string, boolean>
  lastRetry?: string
  retried: boolean
  /** The newest-created root tool call finished with nothing since; its journal id keys the stall.
   *  `at` is when it was seen finishing; `turn`, the turn it ran in. */
  tool?: { row: JournalRowRef; at: number; turn?: string }
  /** A turn already running when the watch began (an app restart): a tool still running in it
   *  is unknown here, so its quiet is not told as a stall. Undefined until the start read says. */
  blindTurn?: string | null
  /** Bumped by a journal reset: a read begun before it describes the replaced journal. */
  generation: number
  cancelTimer: () => void
  unsubscribe: () => void
}

type Timer = (run: () => void, delayMs: number) => () => void

const HOST_SLEPT_MS = 60_000
const TURN_START_SLACK_MS = 5_000
// An item read still out may be output that resumed: the notice waits for it.
const READ_SETTLE_MS = 5_000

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
      paused: new Set(),
      plain: new Map(),
      reading: new Map(),
      retried: false,
      generation: 0,
      cancelTimer: () => {},
      unsubscribe: () => {}
    }
    this.watches.set(sessionId, watch)
    watch.unsubscribe = this.journal.observe(sessionId, (ids) =>
      this.changed(sessionId, watch, ids)
    )
    this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS)
    void this.journal
      .head(sessionId)
      .then((head) => {
        const turn = head?.latestTurn
        // Its row is written as the turn starts working; one written well before is a restart's.
        watch.blindTurn =
          turn?.turn.state === 'running' && turn.observedAt < startedAt - TURN_START_SLACK_MS
            ? turn.itemId
            : null
      })
      .catch((error: unknown) => {
        console.warn('[orchestration] reading a chat model-wait start failed', sessionId, error)
      })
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
      watch.cancelTimer()
      watch.unsubscribe()
    }
  }

  private changed(sessionId: string, watch: Watch, itemIds: readonly string[] | null): void {
    if (!itemIds) {
      watch.generation += 1
      watch.paused.clear()
      watch.plain.clear()
      watch.reading.clear()
      watch.activityAt = this.now()
      watch.tool = undefined
      return
    }
    for (const itemId of itemIds) {
      const output = watch.plain.get(itemId)
      if (output !== undefined) {
        watch.activityAt = this.now()
        watch.lastRetry = undefined
        if (output) {
          watch.tool = undefined
        }
      } else if (watch.reading.has(itemId)) {
        // A tool streaming its output commits often: one read in flight, then one for the latest.
        watch.reading.set(itemId, true)
      } else {
        this.read(sessionId, watch, itemId)
      }
    }
  }

  private read(sessionId: string, watch: Watch, itemId: string): void {
    const { generation } = watch
    const current = () => this.watches.get(sessionId) === watch && watch.generation === generation
    watch.reading.set(itemId, false)
    void this.journal
      .item(sessionId, itemId)
      .then((item) => {
        if (item && current()) {
          this.classify(sessionId, watch, item)
        }
      })
      .catch((error: unknown) => {
        console.warn('[orchestration] reading a chat model-wait item failed', sessionId, error)
      })
      .finally(() => {
        if (!current()) {
          return
        }
        const again = watch.reading.get(itemId)
        watch.reading.delete(itemId)
        if (again) {
          this.read(sessionId, watch, itemId)
        }
      })
  }

  private classify(sessionId: string, watch: Watch, item: AgentJournalRenderItem): void {
    const at = this.now()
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
    watch.activityAt = at
    watch.lastRetry = undefined
    // A running root tool's output is tool time: the finished call it runs beside still keys the stall.
    const rootTool = body.kind === 'tool-call' && isRootAgentJournalItem(item)
    const output =
      body.kind !== 'turn' && body.kind !== 'status' && !(rootTool && body.state === 'running')
    if (rootTool && body.state !== 'running') {
      // Parallel calls finish in any order: the newest-created one keys the stall, as at a restart.
      const { tool } = watch
      const newest = !tool || journalRowAfter(item, tool.row)
      const scope = item.turnScope
      watch.tool = newest
        ? { row: journalRowRef(item), at, ...(scope?.kind === 'turn' ? { turn: scope.turnItemId } : {}) }
        : { ...tool, at }
    } else if (output || (body.kind === 'turn' && body.state !== 'running')) {
      // A turn's end, or a new turn, is past the last turn's tool.
      watch.tool = undefined
    }
    // A queued follow-up runs as a new provider turn under the same working status.
    if (body.kind === 'turn' && body.state === 'running' && body.turnId !== watch.turnId) {
      if (watch.turnId !== undefined) {
        watch.tool = undefined
        watch.turnKey = `${sessionId}:${watch.activityAt}`
        watch.retried = false
        watch.lastRetry = undefined
      }
      watch.turnId = body.turnId
    }
    const pauses =
      (body.kind === 'tool-call' && isRootAgentJournalItem(item) && body.state === 'running') ||
      ((body.kind === 'approval' || body.kind === 'question') &&
        body.resolution.state === 'pending')
    if (pauses) {
      watch.paused.add(itemId)
    } else {
      watch.paused.delete(itemId)
      if (body.kind !== 'tool-call' && body.kind !== 'approval' && body.kind !== 'question') {
        watch.plain.set(itemId, output)
      }
    }
  }

  private arm(sessionId: string, watch: Watch, delayMs: number): void {
    const dueAt = this.now() + delayMs
    watch.cancelTimer = this.setTimer(() => this.elapsed(sessionId, watch, dueAt), delayMs)
  }

  private elapsed(sessionId: string, watch: Watch, dueAt: number): void {
    if (this.watches.get(sessionId) !== watch) {
      return
    }
    // Fired long after it was due: the machine slept, and the provider gets a stretch to reconnect.
    if (this.now() - dueAt > HOST_SLEPT_MS) {
      watch.activityAt = this.now()
      this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS)
      return
    }
    // A tool or person ending is itself a change, which restarts the stopwatch from there.
    if (watch.paused.size > 0) {
      this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS)
      return
    }
    const waited = this.now() - watch.activityAt
    if (waited < WORKER_MODEL_WAIT_MS) {
      this.arm(sessionId, watch, WORKER_MODEL_WAIT_MS - waited)
      return
    }
    if (watch.reading.size > 0) {
      this.arm(sessionId, watch, READ_SETTLE_MS)
      return
    }
    const { activityAt, lastRetry } = watch
    // In a turn begun before the watch, a parallel call may still run unseen: no stall label.
    const tool =
      watch.tool && watch.blindTurn !== undefined && watch.tool.turn !== watch.blindTurn
        ? watch.tool
        : undefined
    const notice: Omit<WorkerModelWaitNotice, 'from'> = {
      kind: 'waiting',
      stretchKey: tool ? `tool:${tool.row.itemId}` : `${watch.turnKey}:${activityAt}`,
      // A context-usage row after the tool moves the stopwatch, not the stall's start.
      waitedMs: tool ? this.now() - tool.at : waited,
      ...(tool ? { afterTool: true, toolReturnedAt: tool.at } : {}),
      ...(lastRetry ? { lastSeen: lastRetry } : {})
    }
    void this.journal
      .head(sessionId)
      .catch((error: unknown) => {
        console.warn('[orchestration] reading a chat journal head failed', sessionId, error)
        return null
      })
      .then((head) => {
        if (this.watches.get(sessionId) !== watch || watch.activityAt !== activityAt) {
          // A change meanwhile restarted the stopwatch, and the timer armed below tells of it.
          return
        }
        if (watch.reading.size > 0) {
          watch.cancelTimer()
          this.arm(sessionId, watch, READ_SETTLE_MS)
          return
        }
        const cursor = head?.cursor
        this.report(sessionId, {
          ...notice,
          ...(cursor ? { journalHead: `${cursor.epoch}:${cursor.sequence}` } : {})
        })
      })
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
        if (
          notice.journalHead &&
          modelWaitToldAtHead(db, dispatch.run_id, dispatch.id, notice.journalHead)
        ) {
          continue
        }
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
