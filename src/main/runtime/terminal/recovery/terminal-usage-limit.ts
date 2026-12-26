import { BoundedMap } from '#shared/collections/bounded-map'
import { matchesClaudeOpening } from './claude-terminal-onward-gate'
import { isEquivalentPaneKey, paneIdentityKey } from '#shared/workspace-layout/stable-pane-id'
import { isHostShuttingDown } from '../../../host/host-shutdown-state'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalLimit
} from '../../../providers/accounts/automatic-switch-adapter'
import { AutomaticSwitchLimitReachedDeduper } from '../../../telemetry/automatic-account-switch-limit-telemetry'
import {
  trackAutomaticAccountSwitchAttempt,
  trackAutomaticAccountSwitchContinued
} from '../../../telemetry/automatic-account-switch-telemetry'
import {
  classifyTerminalAdapterLimit,
  detectClaudeTerminalUsageLimit,
  noteDisabledOrRemoteTerminalLimit,
  noteLocalTerminalLimit,
  observeTerminalLimitGate,
  isTerminalPaneCurrent,
  type TerminalLimitSwitchOutcome,
  type TerminalUsageLimitDeps
} from './terminal-usage-limit-detect'
import {
  resolveTerminalOnwardAccount,
  takeTerminalOnward,
  type ActiveTerminalOnward,
  type PendingTerminalOnward
} from './terminal-usage-limit-onward'
import {
  continueLimitedTerminal,
  UNMOVED,
  type InFlightTerminalSwitch
} from './terminal-usage-limit-join'
import * as outcomes from './terminal-outcome-tracking'

export type { TerminalLimitSwitchOutcome, TerminalUsageLimitDeps }

import {
  isAgentPaneIdlePhase,
  TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS as WAIT
} from '../../session-lifecycle/projection/automatic-pane-move'

/** Event-driven terminal usage-limit trigger and spent-account turn-end mover. */
export class TerminalUsageLimit {
  private readonly outcomeByPane = new Map<string, outcomes.TerminalOutcomeEntry>()
  private readonly settledOutcomeKeys = new Set<string>()
  private pendingOnwardByPane = new Map<string, PendingTerminalOnward>()
  private readonly inFlightSwitchByProvider = new Map<
    AutomaticSwitchAdapter['provider'],
    InFlightTerminalSwitch
  >()
  private readonly childStops = new BoundedMap<string, number>({ maxEntries: 512 })
  private readonly limitReached = new AutomaticSwitchLimitReachedDeduper()
  private readonly startedAt: number
  private sawEnabled = false
  constructor(private readonly deps: TerminalUsageLimitDeps) {
    this.startedAt = deps.now()
  }

  clearPendingOnward(): void {
    // Deliveries already in flight can only write to the discarded map.
    this.pendingOnwardByPane = new Map()
  }

  notePtyExited(ptyId: string): void {
    for (const [key, pending] of this.pendingOnwardByPane) {
      if (pending.provider === 'claude' && pending.ptyId === ptyId) {
        this.pendingOnwardByPane.delete(key)
      }
    }
  }

  observe(change: AgentPaneChange, retry?: outcomes.TerminalOutcomeEntry): void {
    const beganWorking =
      (change.kind === 'moved' && change.to === 'working') ||
      (change.kind === 'seeded' && change.fromTitle && change.phase === 'working')
    // OSC can move the pane to working before the prompt hook supplies the turn identity.
    if (beganWorking || (change.kind === 'observed' && change.phase === 'working')) {
      outcomes.trackTerminalWorkingTurn(
        change,
        this.outcomeByPane.get(change.paneKey),
        this.pendingOnwardByPane,
        this.deps
      )
    }

    const gate = observeTerminalLimitGate(change, isAgentPaneIdlePhase)
    const { isRestored } = gate
    // A foreign stop can put the pane at idle before the opened turn's own end arrives.
    const isTurnEnd =
      gate.isTurnEnd ||
      (change.kind === 'observed' &&
        change.phase === 'done' &&
        this.pendingOnwardByPane.size > 0 &&
        this.isPendingTurnEnd(change.paneKey))
    const switchingEnabled = this.deps.isSwitchingEnabled()
    const disabled = !switchingEnabled && this.sawEnabled
    this.sawEnabled = switchingEnabled
    if (disabled) {
      this.clearPendingOnward()
      this.deps.paneMover()?.clearHolderSnapshots()
    }
    if (isRestored) {
      this.pendingOnwardByPane.delete(paneIdentityKey(change.paneKey))
    }
    const held = change.kind === 'observed' && change.heldFailure
    if (!isTurnEnd && !isRestored && !held) {
      return
    }
    const row = this.deps.readHookRow(change.paneKey)
    if (row?.agentType === 'claude' && row.observation?.origin === 'launch') {
      return
    }
    const eligibleRow =
      row && !row.structuredHost && !row.providerSessionOnly && row.agentType ? row : null
    if (held) {
      this.noteChildWorkActive(change, eligibleRow, switchingEnabled)
      return
    }
    const entry = this.outcomeByPane.get(change.paneKey)
    if (entry?.onward && entry.unhydrated && entry.stateStartedAt === eligibleRow?.stateStartedAt) {
      retry ??= entry
    }
    if (
      retry &&
      !outcomes.canRetryTerminalWarm(entry, retry, eligibleRow, this.deps.phaseOf(change.paneKey))
    ) {
      return
    }
    const now = this.deps.now()
    const isRemote = Boolean(change.workspace?.sshHostId)
    if (!switchingEnabled || isRemote) {
      noteDisabledOrRemoteTerminalLimit(
        this.limitReached,
        change.paneKey,
        eligibleRow,
        now,
        this.startedAt,
        isTurnEnd,
        isRemote,
        switchingEnabled
      )
      return
    }
    if (outcomes.isTerminalOutcomeHandled(entry, eligibleRow)) {
      return
    }
    const adapter = eligibleRow ? this.adapterForAgent(eligibleRow.agentType!) : undefined
    const limit =
      eligibleRow && adapter?.terminal ? (adapter.terminal.limit?.(eligibleRow, now) ?? null) : null
    if (isRestored && (limit?.cause === 'prediction-denied' || this.alreadySettled(eligibleRow))) {
      return
    }
    const onward = retry
      ? (retry.onward ?? null)
      : isTurnEnd
        ? takeTerminalOnward(this.pendingOnwardByPane, change.paneKey, eligibleRow, adapter, limit)
        : null
    if (onward && 'refused' in onward) {
      trackAutomaticAccountSwitchContinued({
        provider: 'claude',
        surface: 'terminal',
        hop: onward.hop,
        result: 'failed_other',
        reason: onward.refused
      })
      return
    }
    if (!onward) {
      noteLocalTerminalLimit(
        this.limitReached,
        change.paneKey,
        eligibleRow,
        adapter,
        limit,
        this.startedAt,
        isTurnEnd
      )
    }
    if (eligibleRow && adapter?.terminal && (onward || limit)) {
      const failure = limit ?? {}
      const warmRetry = retry
        ? undefined
        : (entry: outcomes.TerminalOutcomeEntry) => this.observe(change, entry)
      outcomes.trackTerminalOutcome(
        this.outcomeByPane,
        this.settledOutcomeKeys,
        change.paneKey,
        eligibleRow,
        async (next) => {
          if (isHostShuttingDown()) {
            return UNMOVED
          }
          next.dispatchId =
            entry?.unhydrated &&
            entry.stateStartedAt === next.stateStartedAt &&
            entry.dispatchId !== undefined
              ? entry.dispatchId
              : this.deps.paneMover().paneRestartDispatchId?.(change.paneKey)
          return this.handle(eligibleRow, adapter, failure, onward, isRestored, next, warmRetry)
        },
        true
      )
    }
  }

  private noteChildWorkActive(
    change: AgentPaneChange,
    row: AgentStatusIpcPayload | null,
    switchingEnabled: boolean
  ): void {
    const session = row?.providerSession?.id ?? row?.launchToken ?? paneIdentityKey(change.paneKey)
    if (
      switchingEnabled &&
      change.workspace &&
      !change.workspace.sshHostId &&
      row?.agentType === 'claude' &&
      row.state === 'working' &&
      row.mainAgent?.state === 'done' &&
      !row.claudeTaskWakeupPending &&
      row.mainAgent.stateStartedAt >= this.startedAt &&
      this.childStops.get(session) !== row.mainAgent.stateStartedAt &&
      detectClaudeTerminalUsageLimit(row, change.at)
    ) {
      this.childStops.set(session, row.mainAgent.stateStartedAt)
      trackAutomaticAccountSwitchAttempt({
        provider: 'claude',
        surface: 'terminal',
        runtime: 'local',
        outcome: 'skipped',
        skip_reason: 'child_work_active',
        hop: 0,
        onward: false
      })
    }
  }

  // Reattaching the same leaf under a new tab can replay an already settled limit.
  private alreadySettled(row: AgentStatusIpcPayload | null): boolean {
    if (row?.agentType !== 'claude' || !row.mainAgent?.failure) {
      return false
    }
    const end = outcomes.terminalRowTurnEndedAt(row)
    for (const key of this.settledOutcomeKeys) {
      const prior = this.outcomeByPane.get(key)
      const sameStop = prior?.isClaude && prior.resolvedAccount && prior.turnEndedAt === end
      if (sameStop && key !== row.paneKey && isEquivalentPaneKey(key, row.paneKey)) {
        return true
      }
    }
    return false
  }

  private isPendingTurnEnd(paneKey: string): boolean {
    const pending = this.pendingOnwardByPane.get(paneIdentityKey(paneKey))
    if (!pending?.opening || this.deps.phaseOf(paneKey) !== 'done') {
      return false
    }
    const row = this.deps.readHookRow(paneKey)
    return (
      !!row &&
      row.observation?.origin === 'hook' &&
      row.observation.kind === 'transition' &&
      row.turnEndedAt !== undefined &&
      matchesClaudeOpening(pending, row)
    )
  }

  reconcileHydratedPane(paneKey: string): void {
    const phase = this.deps.phaseOf(paneKey)
    if (isAgentPaneIdlePhase(phase)) {
      this.observe(outcomes.seededLocalPaneChange(paneKey, phase, this.deps.now()))
    }
  }

  awaitLimitSwitch(
    paneKey: string,
    stateStartedAt: number
  ): Promise<TerminalLimitSwitchOutcome> | null {
    return outcomes.awaitTerminalOutcome(this.outcomeByPane.get(paneKey), stateStartedAt)
  }

  classifyLimit(row: AgentStatusIpcPayload, now: number) {
    return classifyTerminalAdapterLimit(
      row.agentType ? this.adapterForAgent(row.agentType) : undefined,
      row,
      now
    )
  }

  private adapterForAgent(agentType: string): AutomaticSwitchAdapter | undefined {
    return [...this.deps.adapters().values()].find((a) =>
      a.terminal?.agents.some((agent) => agent === agentType)
    )
  }

  private async handle(
    row: AgentStatusIpcPayload,
    adapter: AutomaticSwitchAdapter,
    limit: AutomaticSwitchTerminalLimit,
    pending: ActiveTerminalOnward | null,
    isRestored: boolean,
    entry: outcomes.TerminalOutcomeEntry,
    retryWarm?: (entry: outcomes.TerminalOutcomeEntry) => void
  ): Promise<TerminalLimitSwitchOutcome> {
    const { paneKey } = row
    const terminal = adapter.terminal!
    const now = this.deps.now()
    const deadline = now + (this.deps.attemptTimeoutMs ?? WAIT)
    const capture = this.deps.paneMover().capturePaneRestartWorker
    const initial = capture && terminal.paneForKey?.(paneKey)
    const worker = initial ? capture(initial) : undefined
    const resolved = await outcomes.findTerminalLimitPane(
      terminal,
      paneKey,
      isRestored,
      deadline,
      this.deps.now
    )
    if (entry.superseded) {
      return UNMOVED
    }
    const pane = resolved.timedOut ? null : resolved.pane
    const account = pane ? terminal.paneAccount(pane) : undefined
    if (!pane || account === undefined) {
      entry.unhydrated =
        isRestored || resolved.timedOut || !resolved.warmReady || !pane ? true : undefined
      entry.onward = entry.unhydrated ? pending : undefined
      if (resolved.timedOut && retryWarm) {
        void resolved.warm?.then((ready) => ready && retryWarm(entry)).catch(() => undefined)
      }
      return UNMOVED
    }
    if (
      initial &&
      (initial.pty.ptyId !== pane.pty.ptyId ||
        initial.pty.incarnationId !== pane.pty.incarnationId ||
        initial.session?.id !== pane.session?.id)
    ) {
      return UNMOVED
    }
    const onwardAccount = resolveTerminalOnwardAccount(pending ?? undefined, adapter, pane, account)
    const onward = onwardAccount === null ? null : pending
    if (onward && !onwardAccount) {
      return UNMOVED
    }
    const agy = adapter.provider === 'antigravity'
    const session = pane.session?.id
    if (
      (agy && !session) ||
      ((agy || isRestored) && session && row.providerSession && row.providerSession.id !== session)
    ) {
      return UNMOVED
    }
    entry.resolvedAccount = true
    const isCurrent = () =>
      this.outcomeByPane.get(paneKey) === entry &&
      !entry.superseded &&
      this.deps.now() < deadline &&
      isTerminalPaneCurrent(this.deps, isAgentPaneIdlePhase, terminal, pane, entry.stateStartedAt)
    const captured = worker ?? capture?.(pane)
    return continueLimitedTerminal({
      dispatchId: entry.dispatchId === undefined ? captured?.dispatchId : entry.dispatchId,
      worker: captured,
      inFlightMap: this.inFlightSwitchByProvider,
      pendingOnwardByPane: this.pendingOnwardByPane,
      row,
      paneKey,
      pane,
      adapter,
      terminal,
      agy,
      limit,
      account,
      onward,
      onwardAccount: onwardAccount ?? undefined,
      turnEndedAt: entry.turnEndedAt,
      entry,
      deps: this.deps,
      now,
      deadline,
      isCurrent,
      canContinue: () => this.outcomeByPane.get(paneKey) === entry && !entry.superseded
    })
  }
}
