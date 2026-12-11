import { vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentPaneChange } from '../../../../agent-hooks/observations/agent-transition-detector'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { TerminalWorkerTurnStops } from './terminal-worker-turn-stops'
import {
  boundRestartSweep,
  reportWorkerStopsAcrossRestart,
  type RestartWorkerStopReportDeps
} from './restart-worker-stop-report'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

export const PANE = 'tab_worker:11111111-1111-4111-8111-111111111111'
export const HANDLE = 'term_worker'
export const COORDINATOR = 'term_coordinator'
export const MINUTE = 60_000
export const TURN_START = Date.UTC(2026, 10, 22, 6, 20)
export const TURN_END = Date.UTC(2026, 10, 22, 6, 31)
export const QUIET_SUBJECT = 'Worker went quiet waiting on its background task'

type Timer = { at: number; run: () => void; cancelled: boolean }

/** The lead's turn ended at `since` while its own background task keeps the pane working. */
export function heldRow(since: number, extra: Partial<AgentStatusIpcPayload> = {}) {
  const row: AgentStatusIpcPayload = {
    paneKey: PANE,
    tabId: 'tab_worker',
    worktreeId: 'repo::/w',
    connectionId: null,
    receivedAt: since,
    stateStartedAt: TURN_START,
    turnStartedAt: TURN_START,
    state: 'working',
    workingMode: 'monitoring',
    prompt: '',
    agentType: 'claude',
    backgroundCommands: ['./rig/soak.sh 3'],
    lastAssistantMessage: 'Soak started; waiting for it.',
    mainAgent: { state: 'done', outcome: 'success', stateStartedAt: since },
    ...extra
  }
  return row
}

export function leadWorkingRow(at: number, extra: Partial<AgentStatusIpcPayload> = {}) {
  return heldRow(at, {
    workingMode: undefined,
    backgroundCommands: undefined,
    lastAssistantMessage: undefined,
    mainAgent: { state: 'working', stateStartedAt: at },
    ...extra
  })
}

/** One Orca host over an in-memory database: a restart is a new host over the same database. */
export class QuietWaitHost {
  readonly db = new OrchestrationDb(':memory:')
  readonly runId: string
  readonly dispatchId: string
  readonly rows = new Map<string, AgentStatusIpcPayload | null>()
  timers: Timer[] = []
  waitingForMail = false
  /** The pane's terminal resolves to no handle for now. */
  handleUnresolved = false
  /** Orca quit: the database is closed, as `getDb` reads it then. */
  dbClosed = false
  /** The latest Orca process started. */
  current: TerminalWorkerTurnStops | null = null
  readonly notify = vi.fn<WorkerTurnStopReportDeps['notify']>()
  private at = 0
  private stampedSequence = 0
  private readonly stampedPresence = new Map<string, string>()

  constructor() {
    const run = this.db.createRun({
      objective: 'quiet',
      coordinatorHandle: COORDINATOR,
      coordinatorPaneKey: `tab_c:${PANE.split(':')[1]}`
    })
    this.runId = run.id
    const task = this.db.createTask({ spec: 'run the soak', runId: run.id })
    this.dispatchId = this.db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: HANDLE,
      assigneePaneKey: PANE,
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER
    }).id
  }

  deps(incarnation = 'incarnation_1') {
    return {
      getDb: () => (this.dbClosed ? null : this.db),
      isWaitingForMail: () => this.waitingForMail,
      notify: this.notify,
      readHookRow: (paneKey: string) => this.rows.get(paneKey) ?? null,
      getHandle: (paneKey: string) => (paneKey === PANE && !this.handleUnresolved ? HANDLE : null),
      getProcessIncarnation: () => incarnation,
      setTimer: (run: () => void, delayMs: number) => {
        const timer = { at: Date.now() + delayMs, run, cancelled: false }
        this.timers.push(timer)
        return { cancel: () => (timer.cancelled = true) }
      },
      readScreen: () => Promise.reject(new Error('no screen in this test')),
      takeOpenApproval: () => Promise.resolve(null),
      markApprovalReported: () => {}
    }
  }

  /** The production hook ingress of one Orca process. A first start has no restart offers to read,
   *  so its custody is settled at once; a restart's settles when its sweep has armed the waits. */
  startOrca(incarnation?: string, custodySettled = true): TerminalWorkerTurnStops {
    const orca = new TerminalWorkerTurnStops(this.deps(incarnation))
    this.current = orca
    if (custodySettled) {
      orca.backgroundWaits.custody.settled()
    }
    return orca
  }

  /** The production restart adopter, with background waits re-armed by the new process. */
  async restart(
    rows: Record<string, AgentStatusIpcPayload | null>,
    incarnation = 'incarnation_after_restart',
    chats: RestartWorkerStopReportDeps['chats'] = null,
    /** Hook rows the new process seeds before its adopter runs. */
    seed: (orca: TerminalWorkerTurnStops) => void = () => {},
    /** Sweep steps a test makes fail, given the new process. */
    overrides: (orca: TerminalWorkerTurnStops) => Partial<RestartWorkerStopReportDeps> = () => ({})
  ): Promise<TerminalWorkerTurnStops> {
    for (const timer of this.timers) {
      timer.cancelled = true
    }
    this.dbClosed = false
    for (const [paneKey, row] of Object.entries(rows)) {
      this.rows.set(paneKey, row)
    }
    const orca = this.startOrca(incarnation, false)
    seed(orca)
    await this.sweep(orca, incarnation, chats, overrides)
    return orca
  }

  /** As production runs the sweep: bounded from when it first waits on `prerequisite`, which
   *  stands for a start's launch continuation and restored owners. */
  async restartAfter(
    prerequisite: Promise<unknown>,
    rows: Record<string, AgentStatusIpcPayload | null>,
    chats: RestartWorkerStopReportDeps['chats'],
    overrides: (orca: TerminalWorkerTurnStops) => Partial<RestartWorkerStopReportDeps> = () => ({}),
    /** How long startup restoration runs before the start first waits on the sweep. */
    restoringMs = 0
  ): Promise<TerminalWorkerTurnStops> {
    for (const timer of this.timers) {
      timer.cancelled = true
    }
    this.dbClosed = false
    for (const [paneKey, row] of Object.entries(rows)) {
      this.rows.set(paneKey, row)
    }
    const orca = this.startOrca('incarnation_2', false)
    vi.setSystemTime(Date.now() + restoringMs)
    const bound = boundRestartSweep(orca, {
      isResumingThisStart: (dispatchId) => overrides(orca).resuming?.(dispatchId) === true
    })
    await bound(prerequisite)
    await this.sweep(orca, 'incarnation_2', chats, overrides)
    return orca
  }

  private async sweep(
    orca: TerminalWorkerTurnStops,
    incarnation: string,
    chats: RestartWorkerStopReportDeps['chats'],
    overrides: (orca: TerminalWorkerTurnStops) => Partial<RestartWorkerStopReportDeps>
  ): Promise<void> {
    await reportWorkerStopsAcrossRestart({
      db: this.db,
      reportDeps: this.deps(incarnation),
      reportRestingPane: (paneKey) => orca.reportRestingPane(paneKey),
      reportUnconfirmedStart: () => Promise.resolve(),
      armBackgroundWait: (dispatchId) => orca.backgroundWaits.custody.arm(this.db, dispatchId),
      backgroundWaitCustody: orca.backgroundWaits.custody,
      chats,
      ...overrides(orca)
    })
    this.stampWrites()
  }

  /** The pane's row changes and its hook posts: an edge when its phase moved, else a re-post. */
  post(
    orca: TerminalWorkerTurnStops,
    row: AgentStatusIpcPayload,
    edge?:
      | {
          from: 'working' | 'done' | 'needs-you'
          to: 'working' | 'done' | 'needs-you'
          transition?: 'needs-input'
        }
      | 'seeded'
  ): void {
    this.rows.set(row.paneKey, row)
    this.at += 1
    const workspace = { worktreeId: 'repo::/w', sshHostId: null }
    const phase = row.state === 'done' ? 'done' : 'working'
    const change: AgentPaneChange =
      edge === 'seeded'
        ? { kind: 'seeded', paneKey: row.paneKey, workspace, phase, at: this.at }
        : edge
          ? {
              kind: 'moved',
              paneKey: row.paneKey,
              workspace,
              from: edge.from,
              to: edge.to,
              at: this.at,
              transition: edge.transition ?? null
            }
          : {
              kind: 'observed',
              paneKey: row.paneKey,
              workspace: null,
              phase,
              at: this.at
            }
    orca.observe(change)
    this.stampWrites()
  }

  advanceTo(at: number): void {
    vi.setSystemTime(at)
    // A timer a callback arms runs on a later pass, as a host timer would.
    for (const timer of this.timers.splice(0)) {
      if (!timer.cancelled && timer.at <= at) {
        timer.run()
        this.stampWrites()
      } else if (!timer.cancelled) {
        this.timers.push(timer)
      }
    }
  }

  /** Steps the clock to `at` a second at a time, letting the async stop reports timers start (and
   *  the retries those arm) finish, as a host's event loop would. */
  async settle(at: number): Promise<void> {
    for (let now = Date.now(); now < at + 1_000; now += 1_000) {
      this.advanceTo(Math.min(now, at))
      await new Promise((resolve) => setImmediate(resolve))
    }
    this.stampWrites()
  }

  /** SQLite stamps writes with the real clock and these tests fake `Date`: restamp new mail and
   *  changed presence with the test clock, as one clock stamps both in production. */
  stampWrites(): void {
    const now = new Date(Date.now()).toISOString().replace('T', ' ').slice(0, 19)
    this.db.db
      .prepare('UPDATE messages SET created_at = ? WHERE sequence > ?')
      .run(now, this.stampedSequence)
    const latest = this.db.db.prepare('SELECT MAX(sequence) AS latest FROM messages').get()
    this.stampedSequence = Number(latest?.latest ?? 0)
    const rows = this.db.db
      .prepare('SELECT dispatch_id, presence, fence, generation FROM worker_presence')
      .all()
    for (const row of rows) {
      const id = String(row.dispatch_id)
      const state = `${String(row.presence)}|${String(row.fence)}|${String(row.generation)}`
      if (this.stampedPresence.get(id) !== state) {
        this.stampedPresence.set(id, state)
        this.db.db
          .prepare('UPDATE worker_presence SET updated_at = ? WHERE dispatch_id = ?')
          .run(now, id)
      }
    }
  }

  workerSends(
    type: 'status' | 'worker_done' | 'escalation',
    subject: string,
    dispatchId = this.dispatchId
  ): void {
    this.db.insertMessage({
      from: `dispatch:${dispatchId}`,
      to: `run:${this.runId}`,
      subject,
      body: subject,
      type,
      runId: this.runId
    })
    this.stampWrites()
  }

  /** The coordinator's quiet-wait notices, oldest first. */
  quietNotices(): { id: string; body: string; type: string }[] {
    return this.db.db
      .prepare(
        'SELECT id, body, type FROM messages WHERE to_handle = ? AND subject = ? ORDER BY sequence'
      )
      .all(`run:${this.runId}`, QUIET_SUBJECT)
      .map((m) => ({ id: String(m.id), body: String(m.body), type: String(m.type) }))
  }

  subjects(): string[] {
    return this.db.db
      .prepare(
        "SELECT subject FROM messages WHERE to_handle = ? AND type = 'escalation' ORDER BY sequence"
      )
      .all(`run:${this.runId}`)
      .map((m) => String(m.subject))
  }

  close(): void {
    this.db.close()
  }
}
