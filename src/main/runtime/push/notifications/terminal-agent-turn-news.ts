// Share desktop completion/input timing and hook rows; phone/connector listeners choose wording and transport.
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import { agentTurnEndedOnPurpose } from '#shared/agent-status/lifecycle/agent-main-agent-verdict'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import {
  AGENT_DONE_QUIET_MS,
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
}

type PendingFinish = {
  /** Waiting out a finish's quiet window. */
  quiet: { cancel: () => void } | null
  /** Flush the already-prepared finish now when late child work holds the same lead turn open. */
  flush?: () => void
  /** The settled lead turn waiting out this quiet window, for every-lead-turn deduplication. */
  leadTurn?: AnnouncedLeadTurn
}

type AnnouncedLeadTurn = {
  kind: 'finished' | 'stopped'
  turnCompletedAt?: number
  leadEndedAt?: number
}

type HeldLeadEnd = AnnouncedLeadTurn & {
  stamp: number
}

export class TerminalAgentTurnNews<Prepared> {
  // A pane's pending finish, until it is sent or the pane moves on.
  private readonly pendingByPane = new Map<string, PendingFinish>()
  private readonly quietAttentionByPane = new Map<
    string,
    ReturnType<typeof createAttentionQuietGate<AgentStatusIpcPayload>>
  >()
  // Per pane, the lead turn last announced (or restored) while held open, until the next turn.
  private readonly announcedLeadTurnByPane = new Map<string, AnnouncedLeadTurn>()
  // Panes that reported live work since their last finish: as the window's, only those wait out
  // the quiet window.
  private readonly workingSeen = new Set<string>()

  constructor(private readonly deps: TerminalAgentTurnNewsDeps<Prepared>) {}

  observe(change: AgentPaneChange): void {
    const { paneKey } = change
    if (change.kind === 'seeded') {
      this.quietAttentionByPane.get(paneKey)?.leave()
      if (change.phase === 'rest') {
        if (this.deps.everyLeadTurn) {
          this.announcedLeadTurnByPane.delete(paneKey)
          this.workingSeen.delete(paneKey)
        }
      } else {
        this.seed(paneKey)
      }
      return
    }
    if (change.kind === 'observed') {
      if (change.phase === 'working') {
        this.observeHeldLead(paneKey, change.workspace?.worktreeId, false)
      } else if (change.phase === 'needs-you') {
        this.quietAttentionByPane.get(paneKey)?.sync()
        if (this.deps.everyLeadTurn) {
          this.observeHeldLead(paneKey, change.workspace?.worktreeId, true)
        }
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
    if (finished && row && this.isAnnouncedLeadTurn(paneKey, row, 'finished')) {
      return
    }
    // Departure retracts occupancy; an accepted finish still owns its queued delivery.
    if (change.to !== 'rest') {
      this.cancelPending(paneKey)
    }
    if (change.to === 'rest') {
      this.announcedLeadTurnByPane.delete(paneKey)
    } else if (transition === 'prompt-submitted') {
      const currentRow = this.deps.everyLeadTurn ? this.deps.readHookRow(paneKey) : null
      if (!currentRow || !this.readHeldLeadEnd(currentRow)) {
        this.announcedLeadTurnByPane.delete(paneKey)
      }
    }
    if (change.to === 'rest') {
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
    this.announcedLeadTurnByPane.clear()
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
      if (
        row?.state === 'done' &&
        !row.structuredHost &&
        agentTurnEndedOnPurpose(row) &&
        !this.isAnnouncedLeadTurn(paneKey, row, 'stopped')
      ) {
        this.deps.stopped({ paneKey, worktreeId: workspace.worktreeId, row })
      }
    }
  }

  private observeHeldLead(
    paneKey: string,
    worktreeId: string | undefined,
    childWaiting: boolean
  ): void {
    const row = this.deps.readHookRow(paneKey)
    if (!row || !worktreeId) {
      return
    }
    if (
      childWaiting ? row.state !== 'waiting' && row.state !== 'blocked' : row.state !== 'working'
    ) {
      return
    }
    const heldEnd = this.readHeldLeadEnd(row)
    if (!heldEnd || this.deps.allClearOnly) {
      if (!childWaiting || row.mainAgent?.state === 'working') {
        this.workingSeen.add(paneKey)
        if (this.deps.everyLeadTurn) {
          this.announcedLeadTurnByPane.delete(paneKey)
        }
      }
      return
    }
    const pending = this.pendingByPane.get(paneKey)
    if (
      this.deps.everyLeadTurn &&
      heldEnd.kind === 'finished' &&
      pending?.flush &&
      (!pending.leadTurn || this.matchesLeadTurn(paneKey, pending.leadTurn, row, 'finished'))
    ) {
      const recorded = this.announcedLeadTurnByPane.get(paneKey)
      const sameRecorded =
        recorded && this.matchesLeadTurn(paneKey, recorded, row, 'finished') ? recorded : undefined
      this.announcedLeadTurnByPane.set(paneKey, {
        kind: 'finished',
        turnCompletedAt:
          heldEnd.turnCompletedAt ??
          pending.leadTurn?.turnCompletedAt ??
          sameRecorded?.turnCompletedAt,
        leadEndedAt:
          heldEnd.leadEndedAt ?? pending.leadTurn?.leadEndedAt ?? sameRecorded?.leadEndedAt
      })
      pending.flush()
      return
    }
    // Announce the lead agent's finish or stop once even while background work holds the pane open.
    if (this.isAnnouncedLeadTurn(paneKey, row, heldEnd.kind)) {
      const recorded = this.announcedLeadTurnByPane.get(paneKey)
      if (
        recorded &&
        recorded.turnCompletedAt === undefined &&
        heldEnd.turnCompletedAt !== undefined
      ) {
        recorded.turnCompletedAt = heldEnd.turnCompletedAt
      }
      return
    }
    this.announcedLeadTurnByPane.set(paneKey, {
      kind: heldEnd.kind,
      turnCompletedAt: heldEnd.turnCompletedAt,
      leadEndedAt: heldEnd.leadEndedAt
    })
    // Unseen work suppresses the alert but still marks the turn announced.
    if (!this.workingSeen.has(paneKey)) {
      return
    }
    this.workingSeen.delete(paneKey)
    this.cancelPending(paneKey)
    const settled = { ...row, state: 'done' as const, stateStartedAt: heldEnd.stamp }
    if (heldEnd.kind === 'stopped') {
      if (!row.structuredHost) {
        this.deps.stopped?.({ paneKey, worktreeId, row: settled })
      }
      return
    }
    this.announce(paneKey, worktreeId, settled, false)
  }

  // Seed restored rows like the window: working counts as seen, settled lead ends as announced.
  private seed(paneKey: string): void {
    const row = this.deps.readHookRow(paneKey)
    // An all-clear listener never heard the lead's finish, so its stamp announces nothing.
    const heldEnd = row ? this.readHeldLeadEnd(row) : null
    if (heldEnd && !this.deps.allClearOnly) {
      this.announcedLeadTurnByPane.set(paneKey, {
        kind: heldEnd.kind,
        turnCompletedAt: heldEnd.turnCompletedAt,
        leadEndedAt: heldEnd.leadEndedAt
      })
    } else if (this.deps.everyLeadTurn) {
      this.announcedLeadTurnByPane.delete(paneKey)
    }
    if (row?.state === 'working' && (!this.deps.everyLeadTurn || !heldEnd)) {
      this.workingSeen.add(paneKey)
    } else if (this.deps.everyLeadTurn && row?.mainAgent?.state === 'working') {
      this.workingSeen.add(paneKey)
    } else if (this.deps.everyLeadTurn && heldEnd) {
      this.workingSeen.delete(paneKey)
    }
  }

  /** The host's announce stamp; for every-lead-turn listeners, any settled lead turn held open by children. */
  private readHeldLeadEnd(row: AgentStatusIpcPayload): HeldLeadEnd | null {
    if (!this.deps.everyLeadTurn) {
      return row.turnCompletedAt !== undefined
        ? { kind: 'finished', stamp: row.turnCompletedAt, turnCompletedAt: row.turnCompletedAt }
        : null
    }
    if (row.sessionBoundary === true) {
      return null
    }
    const lead = row.mainAgent
    if (lead?.state === 'done') {
      if (agentTurnEndedOnPurpose(row)) {
        return { kind: 'stopped', stamp: lead.stateStartedAt, leadEndedAt: lead.stateStartedAt }
      }
      return {
        kind: 'finished',
        stamp: row.turnCompletedAt ?? lead.stateStartedAt,
        turnCompletedAt: row.turnCompletedAt,
        leadEndedAt: lead.stateStartedAt
      }
    }
    return row.turnCompletedAt !== undefined
      ? { kind: 'finished', stamp: row.turnCompletedAt, turnCompletedAt: row.turnCompletedAt }
      : null
  }

  private isAnnouncedLeadTurn(
    paneKey: string,
    row: AgentStatusIpcPayload,
    kind: AnnouncedLeadTurn['kind']
  ): boolean {
    const recorded = this.announcedLeadTurnByPane.get(paneKey)
    return recorded ? this.matchesLeadTurn(paneKey, recorded, row, kind) : false
  }

  private matchesLeadTurn(
    paneKey: string,
    recorded: AnnouncedLeadTurn,
    row: AgentStatusIpcPayload,
    kind: AnnouncedLeadTurn['kind']
  ): boolean {
    if (recorded.kind !== kind) {
      return false
    }
    if (recorded.turnCompletedAt !== undefined && row.turnCompletedAt !== undefined) {
      return recorded.turnCompletedAt === row.turnCompletedAt
    }
    if (recorded.leadEndedAt !== undefined && row.mainAgent?.state === 'done') {
      return recorded.leadEndedAt === row.mainAgent.stateStartedAt
    }
    // Providers like Muse omit `mainAgent` once child work clears; match the all-clear if no new lead work started.
    return (
      this.deps.everyLeadTurn === true &&
      row.state === 'done' &&
      row.turnCompletedAt === undefined &&
      row.mainAgent === undefined &&
      !this.workingSeen.has(paneKey)
    )
  }

  private announce(
    paneKey: string,
    worktreeId: string,
    row: AgentStatusIpcPayload,
    waitOutQuiet: boolean,
    preparedAtHold?: Prepared
  ): void {
    // A structured chat's projected row is announced by the structured lane.
    if (row.structuredHost) {
      return
    }
    const prepared = preparedAtHold ?? this.deps.prepare({ paneKey, worktreeId, row })
    if (!waitOutQuiet) {
      this.deps.deliver(prepared, row)
      return
    }
    const heldLead = this.deps.everyLeadTurn ? this.readHeldLeadEnd(row) : null
    const pending: PendingFinish = {
      quiet: null,
      ...(heldLead
        ? {
            leadTurn: {
              kind: heldLead.kind,
              turnCompletedAt: heldLead.turnCompletedAt,
              leadEndedAt: heldLead.leadEndedAt
            }
          }
        : {})
    }
    const deliverPending = (): void => {
      if (this.pendingByPane.get(paneKey) !== pending) {
        return
      }
      pending.quiet?.cancel()
      pending.quiet = null
      this.pendingByPane.delete(paneKey)
      const latest = this.deps.readHookRow(paneKey)
      const sameTurn = latest?.state === row.state && latest.stateStartedAt === row.stateStartedAt
      this.deps.deliver(prepared, sameTurn ? latest : row)
    }
    pending.flush = deliverPending
    this.pendingByPane.set(paneKey, pending)
    pending.quiet = this.deps.setTimer(deliverPending, AGENT_DONE_QUIET_MS)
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
