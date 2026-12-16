import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider as Provider,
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
import {
  continueLimitedTerminal,
  UNMOVED,
  type InFlightTerminalSwitch
} from './terminal-usage-limit-join'
import { TerminalWaitingQueue, type WaitingStop } from './terminal-waiting-queue'
import type { TerminalLimitLifecycle } from './terminal-limit-availability'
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
  private readonly pendingOnwardByPane = new Map<string, PendingTerminalOnward>()
  private readonly inFlightSwitchByProvider = new Map<Provider, InFlightTerminalSwitch>()
  private readonly limitReached = new AutomaticSwitchLimitReachedDeduper()
  private readonly startedAt: number
  private disposeAvailability?: () => void
  private disposed = false
  private epoch = 0
  private readonly switchingEnabled: () => boolean
  private readonly waiting: TerminalWaitingQueue
  constructor(private readonly deps: TerminalUsageLimitDeps) {
    this.startedAt = deps.now()
    this.switchingEnabled = outcomes.trackTerminalSwitchPreference(deps, () => this.invalidate())
    this.waiting = new TerminalWaitingQueue(
      this.outcomeByPane,
      this.settledOutcomeKeys,
      deps,
      (stop, adapter) =>
        this.handle(stop.row, adapter, stop.limit, null, false, stop.entry, undefined, stop)
    )
  }

  observe(change: AgentPaneChange, retry?: outcomes.TerminalOutcomeEntry): void {
    if (this.disposed) {
      return
    }
    const beganWorking =
      (change.kind === 'moved' && change.to === 'working') ||
      (change.kind === 'seeded' && change.fromTitle && change.phase === 'working')
    if (beganWorking) {
      this.waiting.sync(change.paneKey, null)
      const previousStop = this.outcomeByPane.get(change.paneKey)
      if (previousStop && !this.deps.readHookRow(change.paneKey)) {
        previousStop.superseded = true
      }
    }
    const { isTurnEnd, isRestored } = observeTerminalLimitGate(change, isAgentPaneIdlePhase)
    const switchingEnabled = this.switchingEnabled()
    if (isRestored) {
      this.pendingOnwardByPane.delete(change.paneKey)
    }
    if (!isTurnEnd && !isRestored) {
      return this.waiting.observe(change)
    }
    const row = this.deps.readHookRow(change.paneKey)
    const eligibleRow =
      row && !row.structuredHost && !row.providerSessionOnly && row.agentType ? row : null
    this.waiting.sync(change.paneKey, eligibleRow)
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
      this.waiting.sync(change.paneKey, null)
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

  bindAvailability: TerminalLimitLifecycle['bindAvailability'] = (settings, dispose) => {
    if (this.disposed) {
      return dispose()
    }
    this.waiting.settings = settings
    this.disposeAvailability = dispose
  }

  refreshAvailability: TerminalLimitLifecycle['refreshAvailability'] = (providers) =>
    this.deps.isSwitchingEnabled() ? this.waiting.refresh(providers) : this.invalidate()

  notePtyExited = (ptyId: string): void => this.waiting.retire(ptyId)

  private invalidate(): void {
    this.epoch++
    this.waiting.clearAll()
    this.pendingOnwardByPane.clear()
    this.inFlightSwitchByProvider.clear()
  }

  dispose(): void {
    this.disposed = true
    this.disposeAvailability?.()
    this.disposeAvailability = undefined
    this.invalidate()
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
    const adapter = row.agentType ? this.adapterForAgent(row.agentType) : undefined
    return classifyTerminalAdapterLimit(adapter, row, now)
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
    wake?: WaitingStop
  ): Promise<TerminalLimitSwitchOutcome> {
    const { paneKey } = row
    const terminal = adapter.terminal!
    const now = this.deps.now()
    const epoch = this.epoch
    const waiting =
      wake ??
      (!pending && !limit.cause && terminal.resumes
        ? this.waiting.begin(row, adapter, limit, entry)
        : undefined)
    const token = waiting?.token
    const currentPane = (pane: NonNullable<WaitingStop['pane']>) =>
      isTerminalPaneCurrent(this.deps, terminal, pane, entry.stateStartedAt, !!wake)
    const canAct = () => {
      const floor = adapter.after()
      return Number.isFinite(floor) && entry.turnEndedAt > floor
    }
    if (wake && (!wake.pane || !canAct() || !currentPane(wake.pane))) {
      this.waiting.remove(wake)
      return UNMOVED
    }
    const deadline = now + (this.deps.attemptTimeoutMs ?? WAIT)
    const resolved = await outcomes.findTerminalLimitPane(
      terminal,
      paneKey,
      isRestored,
      deadline,
      this.deps.now
    )
    if (epoch !== this.epoch || (waiting && !this.waiting.current(waiting))) {
      return UNMOVED
    }
    const pane = resolved.timedOut ? null : resolved.pane
    const account = pane ? terminal.paneAccount(pane) : undefined
    if (!pane || account === undefined) {
      if (!wake) {
        entry.unhydrated = isRestored || resolved.timedOut || !resolved.warmReady ? true : undefined
        entry.onward = entry.unhydrated ? pending : undefined
      }
      if (resolved.timedOut) {
        outcomes.retryAfterTerminalWarm(resolved.warm, () => {
          if (wake) {
            return this.waiting.retryWarm(wake, token!)
          }
          if (epoch === this.epoch && (!waiting?.pane || currentPane(waiting.pane))) {
            retryWarm?.(entry)
          }
        })
      } else if (wake) {
        this.waiting.remove(wake)
      }
      return UNMOVED
    }
    if (!outcomes.bindTerminalAttemptPane(this.waiting, waiting, pane, currentPane)) {
      return UNMOVED
    }
    const onwardAccount = resolveTerminalOnwardAccount(pending ?? undefined, adapter, pane, account)
    const onward = onwardAccount === null ? null : pending
    if (onward && !onwardAccount) {
      return UNMOVED
    }
    if (!outcomes.matchesTerminalLimitSession(adapter, pane, row)) {
      return UNMOVED
    }
    entry.resolvedAccount = true
    const canContinue = () =>
      epoch === this.epoch && this.outcomeByPane.get(paneKey) === entry && !entry.superseded
    const isCurrent = () =>
      canContinue() &&
      this.deps.now() < deadline &&
      currentPane(pane) &&
      (!waiting || (terminal.resumes && this.waiting.current(waiting) && canAct()))
    return continueLimitedTerminal({
      inFlightMap: this.inFlightSwitchByProvider,
      pendingOnwardByPane: this.pendingOnwardByPane,
      row,
      pane,
      entry,
      adapter,
      limit,
      account,
      onward,
      onwardAccount: onwardAccount ?? undefined,
      deps: this.deps,
      now,
      deadline,
      isCurrent,
      canContinue,
      isWake: !!wake,
      waiting,
      queue: this.waiting
    })
  }
}
