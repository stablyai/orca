// Share desktop completion/input timing and hook rows; phone/connector listeners choose wording and transport.
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import { mainAgentTurnInterrupted } from '#shared/agent-status/lifecycle/agent-lead-status-fold'
import { agentTurnEndedOnPurpose } from '#shared/agent-status/lifecycle/agent-main-agent-verdict'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import {
  agentDoneQuietMs,
  attentionQuietMs,
  createAttentionQuietGate
} from '#shared/agent-status/lifecycle/agent-transitions'
import { isPiCompatibleAgentType } from '#shared/agent-launch/catalog/pi-agent-kind'

export type TerminalAgentTurnNewsItem = {
  paneKey: string
  worktreeId: string
  row: AgentStatusIpcPayload
}

type TerminalAgentTurnNewsDeps<Prepared> = {
  readHookRow: (paneKey: string) => AgentStatusIpcPayload | null
  /** Runs when the news is decided, so what it reads is that moment's even if delivery waits. */
  prepare: (news: TerminalAgentTurnNewsItem) => Prepared
  /** `row` is the turn's row at delivery: a Stop's reply read from its transcript can land after the
   *  Stop decided the news, and only the row, never what `prepare` read, takes it. */
  deliver: (prepared: Prepared, row: AgentStatusIpcPayload) => void
  setTimer: (run: () => void, delayMs: number) => { cancel: () => void }
  /** Opt-in: a permission request waits its quiet second out first, and is news at once if the host stops. */
  onHostStop?: (deliverNow: () => void) => () => void
  /** Opt-in: a turn began (a prompt went in), told at once. */
  started?: (news: TerminalAgentTurnNewsItem) => void
  /** Opt-in: a turn its user stopped or a newer request replaced, which is otherwise no news. */
  stopped?: (news: TerminalAgentTurnNewsItem) => void
  /** Opt-in: a finish is news only once the pane's children settle too, not when its lead agent does. */
  allClearOnly?: true
  /** Opt-in: every turn the lead agent ends is news, even one the host holds back from notifications while children run. */
  everyLeadTurn?: true
  awaitLimitSwitch?: (paneKey: string, row: AgentStatusIpcPayload) => Promise<boolean> | null
}

type PendingFinish = {
  heldTurn?: number
  switchEndedAt?: number
  /** Waiting out a finish's quiet window. */
  quiet: { cancel: () => void } | null
}

export class TerminalAgentTurnNews<Prepared> {
  // A pane's pending finish, until it is sent or the pane moves on.
  private readonly pendingByPane = new Map<string, PendingFinish>()
  private readonly quietAttentionByPane = new Map<
    string,
    ReturnType<typeof createAttentionQuietGate<AgentStatusIpcPayload>>
  >()
  // Per pane, the `turnCompletedAt` of the turn last announced (or restored), until the next turn.
  private readonly finishedTurnByPane = new Map<string, number>()
  // Panes that reported live work since their last finish: as the window's, only those wait out
  // the quiet window.
  private readonly workingSeen = new Set<string>()

  constructor(private readonly deps: TerminalAgentTurnNewsDeps<Prepared>) {}

  observe(change: AgentPaneChange): void {
    const { paneKey } = change
    if (change.kind === 'seeded') {
      this.quietAttentionByPane.get(paneKey)?.leave()
      if (change.phase !== 'rest') {
        this.seed(paneKey)
      }
      return
    }
    if (change.kind === 'observed') {
      if (change.phase === 'working') {
        this.observeWorking(paneKey, change.workspace?.worktreeId)
      } else if (change.phase === 'needs-you') {
        this.quietAttentionByPane.get(paneKey)?.sync()
      }
      return
    }
    const { transition } = change
    if (transition === 'needs-input') {
      this.clearQuietAttention(paneKey)
    } else {
      this.quietAttentionByPane.get(paneKey)?.leave()
    }
    this.tellOptIn(change)
    const finished = transition === 'turn-finished' || transition === 'errored'
    const row = finished || transition === 'needs-input' ? this.deps.readHookRow(paneKey) : null
    // The all-clear of a turn announced when its lead agent finished: that finish still stands.
    const leadTurnEndedAt = row ? this.leadTurnEndedAt(row) : undefined
    if (
      finished &&
      leadTurnEndedAt !== undefined &&
      (this.finishedTurnByPane.get(paneKey) === leadTurnEndedAt ||
        this.pendingByPane.get(paneKey)?.heldTurn === leadTurnEndedAt)
    ) {
      return
    }
    // Departure retracts occupancy; an accepted finish still owns its queued delivery.
    if (change.to !== 'rest') {
      this.cancelPending(paneKey)
    }
    if (transition === 'prompt-submitted' || change.to === 'rest') {
      this.finishedTurnByPane.delete(paneKey)
    }
    if (change.to === 'rest') {
      delete this.pendingByPane.get(paneKey)?.heldTurn
      this.workingSeen.delete(paneKey)
    }
    if (!row) {
      return
    }
    if (transition === 'needs-input') {
      if (attentionQuietMs(row, this.deps.onHostStop !== undefined) > 0) {
        this.deferAttention(paneKey, change.workspace.worktreeId, row)
      } else {
        this.announce(paneKey, change.workspace.worktreeId, row, false)
      }
      return
    }
    // Goal and Pi agents report a milestone done mid-run; work resuming within the window cancels it.
    const waitOutQuiet = this.workingSeen.has(paneKey) || isPiCompatibleAgentType(row.agentType)
    this.workingSeen.delete(paneKey)
    this.announce(paneKey, change.workspace.worktreeId, row, waitOutQuiet)
  }

  /** A finish decided for this pane and still waiting out its quiet window. */
  hasPending(paneKey: string): boolean {
    return this.pendingByPane.has(paneKey)
  }

  dispose(): void {
    for (const paneKey of this.pendingByPane.keys()) {
      this.cancelPending(paneKey)
    }
    for (const gate of this.quietAttentionByPane.values()) {
      gate.clear()
    }
    this.quietAttentionByPane.clear()
    this.finishedTurnByPane.clear()
    this.workingSeen.clear()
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
    const switchEndedAt = this.pendingByPane.get(paneKey)?.switchEndedAt
    if (switchEndedAt !== undefined && (row.turnStartedAt ?? 0) > switchEndedAt) {
      this.cancelPending(paneKey)
    }
    const turnCompletedAt = this.leadTurnEndedAt(row)
    if (turnCompletedAt === undefined || this.deps.allClearOnly) {
      if (this.pendingByPane.get(paneKey)?.heldTurn !== undefined) {
        this.cancelPending(paneKey)
      }
      this.workingSeen.add(paneKey)
      return
    }
    // Announce the lead agent's turnCompletedAt once even while background work keeps the pane working.
    if (
      this.finishedTurnByPane.get(paneKey) === turnCompletedAt ||
      this.pendingByPane.get(paneKey)?.heldTurn === turnCompletedAt
    ) {
      return
    }
    if (!row.mainAgent?.limitSwitchRegistered || !this.workingSeen.has(paneKey)) {
      this.finishedTurnByPane.set(paneKey, turnCompletedAt)
    }
    // Unseen work suppresses the alert but still marks the turn announced.
    if (!this.workingSeen.has(paneKey)) {
      return
    }
    this.workingSeen.delete(paneKey)
    this.cancelPending(paneKey)
    const finish = { ...row, state: 'done' as const, stateStartedAt: turnCompletedAt }
    this.announce(paneKey, worktreeId, finish, false, undefined, row)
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
    waitOutQuiet: boolean,
    preparedAtHold?: Prepared,
    switchRow: AgentStatusIpcPayload = row
  ): void {
    // A structured chat's projected row is announced by the structured lane.
    if (row.structuredHost) {
      return
    }
    const prepared = preparedAtHold ?? this.deps.prepare({ paneKey, worktreeId, row })
    if (!waitOutQuiet && !(row.state === 'done' && row.mainAgent?.limitSwitchRegistered)) {
      this.deps.deliver(prepared, row)
      return
    }
    const heldTurn = row.mainAgent?.limitSwitchRegistered ? row.turnCompletedAt : undefined
    const pending: PendingFinish = { quiet: null, heldTurn }
    this.pendingByPane.set(paneKey, pending)
    const settle = (deliver: boolean): void => {
      if (this.pendingByPane.get(paneKey) !== pending) {
        return
      }
      this.pendingByPane.delete(paneKey)
      if (pending.heldTurn !== undefined) {
        this.finishedTurnByPane.set(paneKey, pending.heldTurn)
      }
      if (!deliver) {
        return
      }
      const latest = this.deps.readHookRow(paneKey)
      const sameTurn = latest?.state === row.state && latest.stateStartedAt === row.stateStartedAt
      this.deps.deliver(prepared, sameTurn ? latest : row)
    }
    pending.quiet = this.deps.setTimer(() => {
      pending.quiet = null
      const decision =
        this.pendingByPane.get(paneKey) === pending &&
        row.state === 'done' &&
        row.mainAgent?.limitSwitchRegistered
          ? this.deps.awaitLimitSwitch?.(paneKey, switchRow)
          : null
      pending.switchEndedAt = decision ? (switchRow.turnEndedAt ?? row.stateStartedAt) : undefined
      void (decision ? decision.then(settle, () => settle(true)) : settle(true))
    }, agentDoneQuietMs(row))
  }

  private deferAttention(paneKey: string, worktreeId: string, row: AgentStatusIpcPayload): void {
    if (row.structuredHost) {
      return
    }
    // A permission request is decided news that waits; an auth block is news only if it outlasts its wait.
    const prepared =
      row.state === 'waiting' ? this.deps.prepare({ paneKey, worktreeId, row }) : undefined
    const gate = createAttentionQuietGate<AgentStatusIpcPayload>({
      readCurrent: () => this.deps.readHookRow(paneKey),
      setTimer: this.deps.setTimer,
      onHostStop: this.deps.onHostStop,
      deliver: (latest) => this.announce(paneKey, worktreeId, latest, false, prepared),
      onClear: () => {
        if (this.quietAttentionByPane.get(paneKey) === gate) {
          this.quietAttentionByPane.delete(paneKey)
        }
      }
    })
    this.quietAttentionByPane.set(paneKey, gate)
    gate.submit(row)
  }

  private clearQuietAttention(paneKey: string): void {
    this.quietAttentionByPane.get(paneKey)?.clear()
    this.quietAttentionByPane.delete(paneKey)
  }

  private cancelPending(paneKey: string): void {
    this.pendingByPane.get(paneKey)?.quiet?.cancel()
    this.pendingByPane.delete(paneKey)
  }
}
