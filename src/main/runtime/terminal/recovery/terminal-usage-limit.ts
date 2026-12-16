import {
  canMoveExpiredTerminalLimit,
  isFreshTerminalLimit,
  noteFreshOffHostLimit
} from './terminal-usage-limit-cooldown'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { cutCooldownResetAt } from '../../../../shared/settings/host-owned-settings'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider,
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
  mayFollowAgyTerminalMove,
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

/** Moves a terminal pane after its own usage limit. */
export class TerminalUsageLimit {
  private readonly outcomeByPane = new Map<string, outcomes.TerminalOutcomeEntry>()
  private readonly settledOutcomeKeys = new Set<string>()
  private readonly pendingOnwardByPane = new Map<string, PendingTerminalOnward>()
  private readonly inFlightSwitchByProvider = new Map<
    AutomaticSwitchProvider,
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
    const onward = isTurnEnd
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
    // Only a limit on this pane, or its authenticated onward stop, can move it.
    if (eligibleRow && adapter?.terminal && (onward || limit)) {
      const failed = limit ?? {}
      outcomes.trackTerminalOutcome(
        this.outcomeByPane,
        this.settledOutcomeKeys,
        change.paneKey,
        eligibleRow,
        (entry) =>
          this.handle(
            eligibleRow,
            adapter,
            failed,
            now,
            onward,
            isRestored,
            entry,
            retry ? undefined : () => this.observe(change, entry)
          ),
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
    now: number,
    pending: ActiveTerminalOnward | null,
    isRestored: boolean,
    entry: outcomes.TerminalOutcomeEntry,
    retryWarm?: () => void
  ): Promise<TerminalLimitSwitchOutcome> {
    const { paneKey } = row
    const terminal = adapter.terminal!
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
      entry.unhydrated = isRestored || resolved.timedOut ? true : undefined
      if (resolved.timedOut && retryWarm) {
        void resolved.warm?.then((ready) => ready && retryWarm()).catch(() => undefined)
      }
      return UNMOVED
    }
    const onwardAccount = resolveTerminalOnwardAccount(pending ?? undefined, adapter, pane, account)
    const onward = onwardAccount === null ? undefined : (pending ?? undefined)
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
    const fresh = isFreshTerminalLimit(adapter, turnEndedAt, resetAt, now, prediction)
    if (
      !onward &&
      !fresh &&
      !canMoveExpiredTerminalLimit(adapter, account, limit, turnEndedAt, now, this.deps)
    ) {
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
      onward,
      onwardAccount: onwardAccount ?? undefined,
      deps: this.deps,
      hostLaunchHome: this.deps.hostLaunchHome,
      isCurrent,
      deadline
    })
    if (!switched.ok || !isCurrent()) {
      return UNMOVED
    }
    const reason = terminalSwitchReasonOutcome(
      switched.value,
      adapter.label,
      prediction || onward?.cause === 'quota'
    )
    const freshLimit = recorded || recordOffHost()
    if (reason && !freshLimit) {
      return reason
    }
    if (agy && !mayFollowAgyTerminalMove(adapter, paneKey, account, originalCut, !!onward)) {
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
