import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalLimit
} from '../../../providers/accounts/automatic-switch-adapter'
import { AutomaticSwitchLimitReachedDeduper } from '../../../telemetry/automatic-account-switch-limit-telemetry'
import {
  classifyTerminalAdapterLimit,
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
import { continueLimitedTerminal, type InFlightTerminalSwitch } from './terminal-usage-limit-join'
import * as outcomes from './terminal-outcome-tracking'
import { terminalPaneStaysOutcome } from './terminal-usage-limit-stays'

import { TerminalWaitingQueue, type TerminalWaitingStop } from './terminal-waiting-queue'
import {
  isAgentPaneIdlePhase,
  TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS as WAIT
} from '../../session-lifecycle/projection/automatic-pane-move'

export type { TerminalLimitSwitchOutcome, TerminalUsageLimitDeps }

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
  private readonly waiting: TerminalWaitingQueue
  private readonly limitReached = new AutomaticSwitchLimitReachedDeduper()
  private readonly startedAt: number
  private sawEnabled = false
  private disposed = false

  constructor(private readonly deps: TerminalUsageLimitDeps) {
    this.startedAt = deps.now()
    this.waiting = new TerminalWaitingQueue(
      this.outcomeByPane,
      deps,
      (stop, adapter, entry) =>
        this.handle(stop.row, adapter, stop.limit, null, false, entry, undefined, stop),
      this.settledOutcomeKeys
    )
  }

  observe(change: AgentPaneChange, retry?: outcomes.TerminalOutcomeEntry): void {
    if (this.disposed) {
      return
    }
    const beganWorking =
      (change.kind === 'moved' && change.to === 'working') ||
      (change.kind === 'seeded' && change.fromTitle && change.phase === 'working')
    const previousStop = beganWorking ? this.outcomeByPane.get(change.paneKey) : undefined
    if (previousStop && !this.deps.readHookRow(change.paneKey)) {
      previousStop.superseded = true
    }
    if (beganWorking) {
      this.waiting.clear(change.paneKey)
    }
    const { isTurnEnd, isRestored } = observeTerminalLimitGate(change, isAgentPaneIdlePhase)
    const switchingEnabled = this.deps.isSwitchingEnabled()
    const disabled = !switchingEnabled && this.sawEnabled
    this.sawEnabled = switchingEnabled
    if (disabled) {
      this.pendingOnwardByPane.clear()
      this.waiting.clearAll()
      this.deps.paneMover()?.clearHolderSnapshots()
    }
    if (isRestored) {
      this.pendingOnwardByPane.delete(change.paneKey)
    }
    if (!isTurnEnd && !isRestored) {
      return
    }
    const row = this.deps.readHookRow(change.paneKey)
    this.waiting.syncRow(change.paneKey, row)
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
      this.waiting.clear(change.paneKey)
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

  registerDisposer(dispose: () => void): void {
    return this.disposed ? dispose() : this.waiting.registerDisposer(dispose)
  }

  notifyAvailabilityChanged(providers?: Iterable<AutomaticSwitchProvider>, exclude?: string): void {
    if (!this.disposed) {
      this.waiting.recordAvailability(providers, exclude)
    }
  }

  notePtyExited(ptyId: string): void {
    for (const [paneKey, onward] of this.pendingOnwardByPane) {
      if (onward.ptyId === ptyId) {
        this.pendingOnwardByPane.delete(paneKey)
      }
    }
    this.waiting.clearByPtyId(ptyId)
  }

  dispose(): void {
    this.disposed = true
    this.waiting.disposeAll()
    this.pendingOnwardByPane.clear()
    this.inFlightSwitchByProvider.clear()
    this.outcomeByPane.clear()
    this.settledOutcomeKeys.clear()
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
    retryWarm?: (entry: outcomes.TerminalOutcomeEntry) => void,
    wake?: TerminalWaitingStop
  ): Promise<TerminalLimitSwitchOutcome> {
    const { paneKey } = row
    const terminal = adapter.terminal!
    const now = this.deps.now()
    const attempt = wake
      ? undefined
      : {
          startedAt: now,
          availabilityChanged: this.waiting.availabilityChangedSince(adapter.provider)
        }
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
    if (resolved.timedOut) {
      outcomes.retryAfterTerminalWarm(
        resolved.warm,
        wake ? () => this.waiting.retry(wake) : retryWarm?.bind(undefined, entry)
      )
    }
    if (!pane || account === undefined) {
      if (!wake) {
        entry.unhydrated = isRestored || resolved.timedOut || !resolved.warmReady ? true : undefined
        entry.onward = entry.unhydrated ? pending : undefined
      }
      return UNMOVED
    }
    if (wake && entry.waiting !== wake) {
      return UNMOVED
    }
    if (wake && (pane.pty.ptyId !== wake.ptyId || pane.pty.incarnationId !== wake.incarnationId)) {
      this.waiting.clear(paneKey)
      return UNMOVED
    }
    const onwardAccount = resolveTerminalOnwardAccount(pending ?? undefined, adapter, pane, account)
    const onward = onwardAccount === null ? null : pending
    if (onward && !onwardAccount) {
      return UNMOVED
    }
    const spent = { account, turnEndedAt: entry.turnEndedAt, now }
    const stays = terminalPaneStaysOutcome(adapter, row, pane, limit, spent)
    if (stays) {
      return stays
    }
    entry.resolvedAccount = true
    const isCurrent = () =>
      !this.disposed &&
      !entry.superseded &&
      (!wake || (entry.waiting === wake && entry.turnEndedAt > adapter.after())) &&
      this.deps.now() < deadline &&
      isTerminalPaneCurrent(
        this.deps,
        isAgentPaneIdlePhase,
        terminal,
        pane,
        wake ? row.stateStartedAt : entry.stateStartedAt
      )
    const canContinue = () => this.outcomeByPane.get(paneKey) === entry && !entry.superseded
    return continueLimitedTerminal({
      adapter,
      pane,
      row,
      account,
      limit,
      turnEndedAt: entry.turnEndedAt,
      onward,
      onwardAccount: onwardAccount ?? undefined,
      now,
      deadline,
      isWake: wake !== undefined,
      stateStartedAt: () => entry.stateStartedAt,
      isCurrent,
      canContinue,
      deps: this.deps,
      inFlightMap: this.inFlightSwitchByProvider,
      pendingOnwardByPane: this.pendingOnwardByPane,
      notifySwitch: () => this.notifyAvailabilityChanged([adapter.provider], paneKey),
      retainWaiting: (hold) => this.waiting.retain(entry, adapter, pane, row, limit, hold, attempt),
      clearWaiting: () => this.waiting.clear(paneKey)
    })
  }
}
