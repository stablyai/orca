import { canActOnTerminalLimit, noteFreshOffHostLimit } from './terminal-usage-limit-cooldown'
import { automaticSwitchCutIdentity } from '../../../providers/accounts/automatic-account-switch'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { cutCooldownResetAt } from '../../../../shared/settings/host-owned-settings'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalLimit
} from '../../../providers/accounts/automatic-switch-adapter'
import { trackTerminalSwitchContinued } from '../../../telemetry/automatic-account-switch-telemetry'
import { AutomaticSwitchLimitReachedDeduper } from '../../../telemetry/automatic-account-switch-limit-telemetry'
import {
  classifyTerminalAdapterLimit,
  noteDisabledOrRemoteTerminalLimit,
  noteLocalTerminalLimit,
  observeTerminalLimitGate,
  terminalCut,
  isTerminalPaneCurrent,
  terminalSwitchReasonOutcome,
  type TerminalLimitSwitchOutcome,
  type TerminalUsageLimitDeps
} from './terminal-usage-limit-detect'
import {
  maybeRememberTerminalOnward,
  moveLimitedTerminalPane,
  resolveTerminalOnwardAccount,
  takeTerminalOnward,
  type ActiveTerminalOnward,
  type PendingTerminalOnward
} from './terminal-usage-limit-onward'
import { joinOrRunTerminalSwitch, type InFlightTerminalSwitch } from './terminal-usage-limit-join'
import * as outcomes from './terminal-outcome-tracking'

export type { TerminalLimitSwitchOutcome, TerminalUsageLimitDeps }

import {
  isAgentPaneIdlePhase,
  TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS as WAIT
} from '../../session-lifecycle/projection/automatic-pane-move'

const UNMOVED: TerminalLimitSwitchOutcome = { outcome: 'unmoved' }

/** Event-driven terminal usage-limit trigger and spent-account turn-end mover. */
export class TerminalUsageLimit {
  private readonly outcomeByPane = new Map<string, outcomes.TerminalOutcomeEntry>()
  private readonly settledOutcomeKeys = new Set<string>()
  private readonly pendingOnwardByPane = new Map<string, PendingTerminalOnward>()
  private readonly inFlightSwitchByProvider = new Map<
    AutomaticSwitchAdapter['provider'],
    InFlightTerminalSwitch
  >()
  private readonly limitReached = new AutomaticSwitchLimitReachedDeduper()
  private readonly startedAt: number
  private sawEnabled = false
  constructor(private readonly deps: TerminalUsageLimitDeps) {
    this.startedAt = deps.now()
  }

  observe(change: AgentPaneChange, retry?: outcomes.TerminalOutcomeEntry): void {
    const beganWorking =
      (change.kind === 'moved' && change.to === 'working') ||
      (change.kind === 'seeded' && change.fromTitle && change.phase === 'working')
    const previousStop = beganWorking ? this.outcomeByPane.get(change.paneKey) : undefined
    if (previousStop && !this.deps.readHookRow(change.paneKey)) {
      previousStop.superseded = true
    }
    const { isTurnEnd, isRestored } = observeTerminalLimitGate(change, isAgentPaneIdlePhase)
    const switchingEnabled = this.deps.isSwitchingEnabled()
    const disabled = !switchingEnabled && this.sawEnabled
    this.sawEnabled = switchingEnabled
    if (disabled) {
      this.pendingOnwardByPane.clear()
      this.deps.paneMover()?.clearHolderSnapshots()
    }
    if (isRestored) {
      this.pendingOnwardByPane.delete(change.paneKey)
    }
    if (!isTurnEnd && !isRestored) {
      return
    }
    const row = this.deps.readHookRow(change.paneKey)
    const eligibleRow =
      row && !row.structuredHost && !row.providerSessionOnly && row.agentType ? row : null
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
    if (isRestored && limit?.cause === 'prediction-denied') {
      return
    }
    const onward = retry
      ? (retry.onward ?? null)
      : isTurnEnd
        ? takeTerminalOnward(this.pendingOnwardByPane, change.paneKey, eligibleRow, adapter, limit)
        : null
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
        (entry) => this.handle(eligibleRow, adapter, failure, onward, isRestored, entry, warmRetry),
        true
      )
    }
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
    const resolved = await outcomes.findTerminalLimitPane(
      terminal,
      paneKey,
      isRestored,
      deadline,
      this.deps.now
    )
    const pane = resolved.timedOut ? null : resolved.pane
    const account = pane ? terminal.paneAccount(pane) : undefined
    if (!pane || account === undefined) {
      entry.unhydrated = isRestored || resolved.timedOut || !resolved.warmReady ? true : undefined
      entry.onward = entry.unhydrated ? pending : undefined
      if (resolved.timedOut && retryWarm) {
        void resolved.warm?.then((ready) => ready && retryWarm(entry)).catch(() => undefined)
      }
      return UNMOVED
    }
    const onwardAccount = resolveTerminalOnwardAccount(pending ?? undefined, adapter, pane, account)
    const onward = onwardAccount === null ? null : pending
    if (onward && !onwardAccount) {
      return UNMOVED
    }
    const agy = adapter.provider === 'antigravity'
    const session = pane.session?.id
    if (agy && (!session || (row.providerSession && row.providerSession.id !== session))) {
      return UNMOVED
    }
    entry.resolvedAccount = true
    const isCurrent = () =>
      !entry.superseded &&
      this.deps.now() < deadline &&
      isTerminalPaneCurrent(this.deps, isAgentPaneIdlePhase, terminal, pane, entry.stateStartedAt)
    const { turnEndedAt } = entry
    const prediction = limit.cause === 'prediction-denied'
    const resetAt = cutCooldownResetAt({ resetsAt: limit.resetsAt, turnEndedAt }, now)
    const fresh = canActOnTerminalLimit(
      adapter,
      account,
      limit,
      turnEndedAt,
      resetAt,
      now,
      this.deps
    )
    if (!onward && !fresh) {
      return UNMOVED
    }
    const recordOffHost = () =>
      (!onward || onward.cause === 'quota') &&
      terminal.hostAccount() !== account &&
      isCurrent() &&
      noteFreshOffHostLimit(adapter, account, limit, turnEndedAt, resetAt, this.deps.now())
    const recorded = recordOffHost()
    const originalCut = onward?.originalCut ?? terminalCut(turnEndedAt, limit)
    const switched = await joinOrRunTerminalSwitch({
      inFlightMap: this.inFlightSwitchByProvider,
      paneKey,
      pane,
      row,
      adapter,
      limit,
      turnEndedAt,
      resetAt,
      account,
      onward: onward ?? undefined,
      onwardAccount: onwardAccount ?? undefined,
      deps: this.deps,
      isCurrent,
      deadline
    })
    if (!switched.ok || !isCurrent()) {
      return UNMOVED
    }
    const denied = prediction || onward?.cause === 'quota'
    const reason = terminalSwitchReasonOutcome(switched.value, adapter.label, denied)
    const freshLimit = recorded || recordOffHost()
    if (reason && !freshLimit) {
      return reason
    }
    const root = automaticSwitchCutIdentity(`terminal:${paneKey}`, originalCut)
    const ack =
      agy &&
      !!account &&
      (fresh || !!onward) &&
      (adapter.followHostMove?.(root, account, originalCut.turnEndedAt, !!onward, true) ??
        terminal.hostAccount() !== account)
    if (agy && !ack) {
      return UNMOVED
    }
    const outcome = await moveLimitedTerminalPane({
      adapter,
      pane,
      account,
      limit,
      mover: this.deps.paneMover(),
      deps: this.deps,
      deadline,
      isCurrent,
      canContinue: () => this.outcomeByPane.get(paneKey) === entry && !entry.superseded
    })
    maybeRememberTerminalOnward(
      this.pendingOnwardByPane,
      paneKey,
      adapter.provider,
      terminal,
      pane.pty,
      account,
      originalCut,
      outcome,
      this.deps.readHookRow(paneKey)?.stateStartedAt,
      entry.stateStartedAt
    )
    trackTerminalSwitchContinued(
      adapter.provider,
      switched.value,
      outcome,
      this.deps.now() - turnEndedAt
    )
    return outcome
  }
}
