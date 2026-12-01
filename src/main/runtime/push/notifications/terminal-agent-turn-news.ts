// Share desktop completion/input timing and hook rows; phone/connector listeners choose wording and transport.
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import { mainAgentTurnInterrupted } from '../../../../shared/agent-status/lifecycle/agent-lead-status-fold'
import {
  isQuietTaskWakeup,
  leadWorksPastStampedEnd
} from '../../../../shared/agent-status/lifecycle/main-agent-status'
import { agentTurnEndedOnPurpose } from '../../../../shared/agent-status/lifecycle/agent-main-agent-verdict'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  AGENT_DONE_QUIET_MS,
  createAuthBlockQuietGate,
  isTransientAuthBlockStatus
} from '../../../../shared/agent-status/lifecycle/agent-transitions'
import { isPiCompatibleAgentType } from '../../../../shared/agent-launch/catalog/pi-agent-kind'

export type TerminalAgentTurnNewsItem = {
  paneKey: string
  worktreeId: string
  row: AgentStatusIpcPayload
}

export type TerminalAgentTurnNewsDeps<Prepared> = {
  readHookRow: (paneKey: string) => AgentStatusIpcPayload | null
  /** Runs when the news is decided, so what it reads is that moment's even if delivery waits. */
  prepare: (news: TerminalAgentTurnNewsItem) => Prepared
  /** `row` is the turn's row at delivery: a Stop's reply read from its transcript can land after the
   *  Stop decided the news, and only the row, never what `prepare` read, takes it. */
  deliver: (prepared: Prepared, row: AgentStatusIpcPayload) => void
  setTimer: (run: () => void, delayMs: number) => { cancel: () => void }
  /** Opt-in: a turn began (a prompt went in), told at once. */
  started?: (news: TerminalAgentTurnNewsItem) => void
  /** Opt-in: a turn its user stopped or a newer request replaced, which is otherwise no news. */
  stopped?: (news: TerminalAgentTurnNewsItem) => void
  /** Opt-in: a finish is news only once the pane's children settle too, not when its lead agent does. */
  allClearOnly?: true
  /** Opt-in: every turn the lead agent ends is news, even one the host holds back from notifications while children run. */
  everyLeadTurn?: true
  /** Opt-in: a turn the agent started for its own finished background task is no news unless the person joins it. */
  quietTaskWakeups?: true
}

type PendingFinish = {
  /** Waiting out a finish's quiet window. */
  quiet: { cancel: () => void } | null
}

export class TerminalAgentTurnNews<Prepared> {
  // A pane's pending finish, until it is sent or the pane moves on.
  private readonly pendingByPane = new Map<string, PendingFinish>()
  private readonly authQuietByPane = new Map<
    string,
    ReturnType<typeof createAuthBlockQuietGate<AgentStatusIpcPayload>>
  >()
  // Per pane, the `turnCompletedAt` of the turn last announced (or restored), until the next turn.
  private readonly finishedTurnByPane = new Map<string, number>()
  // Panes that reported live work since their last finish: as the window's, only those wait out
  // the quiet window.
  private readonly workingSeen = new Set<string>()
  // Panes whose last finish was a quiet wakeup; a person's prompt reaching that turn later makes it news.
  private readonly quietWakeupEnds = new Set<string>()

  constructor(private readonly deps: TerminalAgentTurnNewsDeps<Prepared>) {}

  observe(change: AgentPaneChange): void {
    const { paneKey } = change
    if (change.kind === 'seeded') {
      this.clearAuthQuiet(paneKey)
      if (change.phase !== 'rest') {
        this.seed(paneKey)
      }
      return
    }
    if (change.kind === 'observed') {
      if (change.phase === 'working') {
        this.observeWorking(paneKey, change.workspace?.worktreeId)
      } else if (change.phase === 'done' && this.quietWakeupEnds.has(paneKey)) {
        this.observeQuietWakeupEnd(paneKey, change.workspace?.worktreeId)
      } else if (change.phase === 'needs-you') {
        this.authQuietByPane.get(paneKey)?.sync()
      }
      return
    }
    this.quietWakeupEnds.delete(paneKey)
    this.clearAuthQuiet(paneKey)
    const { transition } = change
    this.tellOptIn(change)
    const finished = transition === 'turn-finished' || transition === 'errored'
    const row = finished || transition === 'needs-input' ? this.deps.readHookRow(paneKey) : null
    // A wakeup that is no news neither retracts the person's queued finish nor queues its own.
    const quietWakeup =
      this.deps.quietTaskWakeups === true &&
      (finished || transition === 'prompt-submitted') &&
      isQuietTaskWakeup(row ?? this.deps.readHookRow(paneKey) ?? {})
    // The all-clear of a turn announced when its lead agent finished: that finish still stands.
    const leadTurnEndedAt = row ? this.leadTurnEndedAt(row) : undefined
    if (
      finished &&
      leadTurnEndedAt !== undefined &&
      this.finishedTurnByPane.get(paneKey) === leadTurnEndedAt
    ) {
      return
    }
    // Departure retracts occupancy; an accepted finish still owns its queued delivery.
    if (change.to !== 'rest' && !quietWakeup) {
      this.cancelPending(paneKey)
    }
    if (transition === 'prompt-submitted' || change.to === 'rest') {
      this.finishedTurnByPane.delete(paneKey)
    }
    if (change.to === 'rest') {
      this.workingSeen.delete(paneKey)
    }
    if (!row) {
      return
    }
    if (transition === 'needs-input') {
      if (isTransientAuthBlockStatus(row)) {
        this.deferAuthBlock(paneKey, change.workspace.worktreeId, row)
      } else {
        this.announce(paneKey, change.workspace.worktreeId, row, false)
      }
      return
    }
    if (finished && quietWakeup) {
      this.workingSeen.delete(paneKey)
      this.quietWakeupEnds.add(paneKey)
      return
    }
    // Goal and Pi agents report a milestone done mid-run; work resuming within the window cancels it.
    const waitOutQuiet = this.workingSeen.has(paneKey) || isPiCompatibleAgentType(row.agentType)
    this.workingSeen.delete(paneKey)
    this.announce(paneKey, change.workspace.worktreeId, row, waitOutQuiet)
  }

  private observeQuietWakeupEnd(paneKey: string, worktreeId: string | undefined): void {
    const row = this.deps.readHookRow(paneKey)
    if (!row || isQuietTaskWakeup(row) || !worktreeId) {
      return
    }
    // A new session, not the person joining the wakeup.
    if (row.sessionBoundary === true) {
      this.quietWakeupEnds.delete(paneKey)
      return
    }
    this.quietWakeupEnds.delete(paneKey)
    if (row.state === 'done') {
      this.announce(paneKey, worktreeId, row, false)
    }
  }

  /** A finish decided for this pane and still waiting out its quiet window. */
  hasPending(paneKey: string): boolean {
    return this.pendingByPane.has(paneKey)
  }

  dispose(): void {
    for (const paneKey of this.pendingByPane.keys()) {
      this.cancelPending(paneKey)
    }
    for (const gate of this.authQuietByPane.values()) {
      gate.clear()
    }
    this.authQuietByPane.clear()
    this.finishedTurnByPane.clear()
    this.workingSeen.clear()
    this.quietWakeupEnds.clear()
  }

  private tellOptIn(change: Extract<AgentPaneChange, { kind: 'moved' }>): void {
    const { paneKey, workspace } = change
    if (change.transition === 'prompt-submitted' && this.deps.started) {
      const row = this.deps.readHookRow(paneKey)
      if (row && !row.structuredHost) {
        this.deps.started({ paneKey, worktreeId: workspace.worktreeId, row })
      }
    }
    if (change.to === 'rest' && change.from !== 'rest' && this.deps.stopped) {
      const row = this.deps.readHookRow(paneKey)
      if (row?.state === 'done' && !row.structuredHost && agentTurnEndedOnPurpose(row)) {
        this.deps.stopped({ paneKey, worktreeId: workspace.worktreeId, row })
      }
    }
  }

  private observeWorking(paneKey: string, worktreeId: string | undefined): void {
    const row = this.deps.readHookRow(paneKey)
    if (!row || row.state !== 'working' || !worktreeId) {
      return
    }
    const turnCompletedAt = this.leadTurnEndedAt(row)
    if (turnCompletedAt === undefined || this.deps.allClearOnly) {
      this.workingSeen.add(paneKey)
      return
    }
    // A new turn carrying the last one's end is itself seen work whose own end comes later.
    const liveTurn = leadWorksPastStampedEnd(row)
    // Announce the lead agent's turnCompletedAt once even while background work keeps the pane working.
    if (this.finishedTurnByPane.get(paneKey) === turnCompletedAt) {
      // A wakeup carrying that announced end is still live work the person may join.
      if (liveTurn || (this.deps.quietTaskWakeups === true && isQuietTaskWakeup(row))) {
        this.workingSeen.add(paneKey)
      }
      return
    }
    this.finishedTurnByPane.set(paneKey, turnCompletedAt)
    // Unseen work suppresses the alert but still marks the turn announced.
    if (!this.workingSeen.has(paneKey)) {
      if (liveTurn) {
        this.workingSeen.add(paneKey)
      }
      return
    }
    this.workingSeen.delete(paneKey)
    this.cancelPending(paneKey)
    const finish = { ...row, state: 'done' as const, stateStartedAt: turnCompletedAt }
    this.announce(paneKey, worktreeId, finish, false)
    if (liveTurn) {
      this.workingSeen.add(paneKey)
    }
  }

  // Seed restored rows like the window: working counts as seen, stamped completion as announced.
  private seed(paneKey: string): void {
    const row = this.deps.readHookRow(paneKey)
    // An all-clear listener never heard the lead's finish, so its stamp announces nothing.
    const leadTurnEndedAt = row ? this.leadTurnEndedAt(row) : undefined
    if (leadTurnEndedAt !== undefined && !this.deps.allClearOnly) {
      this.finishedTurnByPane.set(paneKey, leadTurnEndedAt)
    }
    if (row?.state === 'working') {
      this.workingSeen.add(paneKey)
    }
  }

  /** The host's announce stamp; for every-lead-turn listeners, else the end of a lead turn its children still hold open. */
  private leadTurnEndedAt(row: AgentStatusIpcPayload): number | undefined {
    if (row.turnCompletedAt !== undefined || !this.deps.everyLeadTurn) {
      return row.turnCompletedAt
    }
    const lead = row.mainAgent
    return lead?.state === 'done' && !mainAgentTurnInterrupted(lead)
      ? lead.stateStartedAt
      : undefined
  }

  private announce(
    paneKey: string,
    worktreeId: string,
    row: AgentStatusIpcPayload,
    waitOutQuiet: boolean
  ): void {
    // A structured chat's projected row is announced by the structured lane.
    if (row.structuredHost) {
      return
    }
    const prepared = this.deps.prepare({ paneKey, worktreeId, row })
    if (!waitOutQuiet) {
      this.deps.deliver(prepared, row)
      return
    }
    const pending: PendingFinish = { quiet: null }
    this.pendingByPane.set(paneKey, pending)
    pending.quiet = this.deps.setTimer(() => {
      this.pendingByPane.delete(paneKey)
      const latest = this.deps.readHookRow(paneKey)
      const sameTurn = latest?.state === row.state && latest.stateStartedAt === row.stateStartedAt
      // A late prompt event can reveal the finished turn as the agent's own wakeup inside the window.
      if (sameTurn && this.deps.quietTaskWakeups === true && isQuietTaskWakeup(latest)) {
        this.quietWakeupEnds.add(paneKey)
        return
      }
      this.deps.deliver(prepared, sameTurn ? latest : row)
    }, AGENT_DONE_QUIET_MS)
  }

  private deferAuthBlock(paneKey: string, worktreeId: string, row: AgentStatusIpcPayload): void {
    if (row.structuredHost) {
      return
    }
    const gate = createAuthBlockQuietGate<AgentStatusIpcPayload>({
      readCurrent: () => this.deps.readHookRow(paneKey),
      setTimer: this.deps.setTimer,
      deliver: (latest) => this.announce(paneKey, worktreeId, latest, false),
      onClear: () => {
        if (this.authQuietByPane.get(paneKey) === gate) {
          this.authQuietByPane.delete(paneKey)
        }
      }
    })
    this.authQuietByPane.set(paneKey, gate)
    gate.submit(row)
  }

  private clearAuthQuiet(paneKey: string): void {
    this.authQuietByPane.get(paneKey)?.clear()
    this.authQuietByPane.delete(paneKey)
  }

  private cancelPending(paneKey: string): void {
    this.pendingByPane.get(paneKey)?.quiet?.cancel()
    this.pendingByPane.delete(paneKey)
  }
}
