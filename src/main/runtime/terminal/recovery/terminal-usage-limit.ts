import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { cutCooldownResetAt } from '../../../../shared/settings/host-owned-settings'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import type {
  AutomaticAccountSwitchCut,
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider
} from '../../../providers/accounts/automatic-switch-adapter'
import { AutomaticSwitchLimitReachedDeduper } from '../../../telemetry/automatic-account-switch-limit-telemetry'
import {
  noteDisabledOrRemoteTerminalLimit,
  noteLocalTerminalLimit,
  observeTerminalLimitGate,
  type TerminalLimitSwitchOutcome,
  type TerminalUsageLimitDeps
} from './terminal-usage-limit-detect'
import {
  isTerminalPaneCurrent,
  resolveTerminalOnwardAccount,
  takeTerminalOnward,
  type PendingTerminalOnward
} from './terminal-usage-limit-onward'
import * as outcomes from './terminal-outcome-tracking'
import {
  finishTerminalLimitMove,
  joinOrRunTerminalSwitch,
  prepareTerminalLimitEligibility,
  resolveWarmTerminalPane,
  type InFlightTerminalSwitch,
  type TerminalLimitHandleArgs
} from './terminal-usage-limit-join'
import { TerminalWaitingQueue } from './terminal-waiting-queue'
import {
  isAgentPaneIdlePhase,
  TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS
} from '../../session-lifecycle/projection/automatic-pane-move'

export type { TerminalLimitSwitchOutcome, TerminalUsageLimitDeps }
const UNMOVED: TerminalLimitSwitchOutcome = { outcome: 'unmoved' }

/** Event-driven per-pane terminal usage-limit trigger, continuation, and waiting re-arm owner. */
export class TerminalUsageLimit {
  private readonly outcomeByPane = new Map<string, outcomes.TerminalOutcomeEntry>()
  private readonly settledOutcomeKeys = new Set<string>()
  private readonly pendingOnwardByPane = new Map<string, PendingTerminalOnward>()
  private readonly inFlightSwitchByProvider = new Map<
    AutomaticSwitchProvider,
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
      (w, adapter) =>
        this.disposed || !this.deps.isSwitchingEnabled()
          ? Promise.resolve(this.waiting.clearAll())
          : this.handle({
              paneKey: w.paneKey,
              row: w.row,
              adapter,
              limit: w.limit,
              now: this.deps.now(),
              isWake: true
            }).then(() => undefined),
      () => outcomes.pruneSettledTerminalOutcomes(this.outcomeByPane, this.settledOutcomeKeys)
    )
  }

  observe(change: AgentPaneChange): void {
    if (this.disposed) {
      return
    }
    outcomes.noteWorkingTerminalSupersession(
      change,
      this.outcomeByPane,
      this.deps.readHookRow,
      (k) => this.waiting.clear(k)
    )
    const { isTurnEnd, isRestored } = observeTerminalLimitGate(change, isAgentPaneIdlePhase)
    const switchingEnabled = this.deps.isSwitchingEnabled()
    if (!switchingEnabled && this.sawEnabled) {
      this.sawEnabled = false
      this.pendingOnwardByPane.clear()
      this.waiting.clearAll()
      this.deps.paneMover()?.clearHolderSnapshots()
    } else if (switchingEnabled) {
      this.sawEnabled = true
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
    const now = this.deps.now()
    const isRemote = Boolean(change.workspace?.sshHostId)
    if (!switchingEnabled || isRemote) {
      return noteDisabledOrRemoteTerminalLimit(
        this.limitReached,
        change.paneKey,
        eligibleRow,
        now,
        this.startedAt,
        isTurnEnd,
        isRemote,
        switchingEnabled
      )
    }
    const adapter = eligibleRow ? this.adapterForAgent(eligibleRow.agentType!) : undefined
    const onward = isTurnEnd
      ? takeTerminalOnward(this.pendingOnwardByPane, change.paneKey, eligibleRow, adapter)
      : null
    const limit =
      !onward && eligibleRow && adapter?.terminal
        ? (adapter.terminal.limit?.(eligibleRow, now) ?? null)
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
    if (
      !eligibleRow ||
      !adapter?.terminal ||
      (!onward &&
        (limit === null ||
          outcomes.isTerminalOutcomeHandled(this.outcomeByPane.get(change.paneKey), eligibleRow)))
    ) {
      return
    }
    outcomes.trackTerminalOutcome(
      this.outcomeByPane,
      this.settledOutcomeKeys,
      change.paneKey,
      eligibleRow,
      () =>
        this.handle({
          paneKey: change.paneKey,
          row: eligibleRow,
          adapter,
          limit: limit ?? {},
          now,
          onward: onward ?? undefined,
          isRestored
        }),
      true
    )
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
      if (!this.deps.isSwitchingEnabled()) {
        this.waiting.clearAll()
      } else if (this.waiting.hasWaiting) {
        this.waiting.wakeProviders(providers, exclude)
      }
    }
  }

  notePtyExited(ptyId: string): void {
    outcomes.clearPendingOnwardByPtyId(this.pendingOnwardByPane, ptyId)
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
    const entry = this.outcomeByPane.get(paneKey)
    return entry &&
      (entry.stateStartedAt === stateStartedAt || entry.turnEndedAt === stateStartedAt)
      ? entry.promise.then((outcome) => (entry.superseded ? { outcome: 'superseded' } : outcome))
      : null
  }

  classifyLimit(row: AgentStatusIpcPayload, now: number) {
    const a = row.agentType ? this.adapterForAgent(row.agentType) : undefined
    const limit = a?.terminal?.limit?.(row, now) ?? null
    return a && limit ? { provider: a.provider, label: a.label, limit } : null
  }

  private adapterForAgent(t: string): AutomaticSwitchAdapter | undefined {
    return [...this.deps.adapters().values()].find((a) => a.terminal?.agents.some((x) => x === t))
  }

  private async handle(args: TerminalLimitHandleArgs): Promise<TerminalLimitSwitchOutcome> {
    const { paneKey, row, adapter, limit, now, onward, isRestored = false, isWake = false } = args
    const terminal = adapter.terminal!
    const deadline = now + (this.deps.attemptTimeoutMs ?? TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS)
    const pane = await resolveWarmTerminalPane(
      terminal,
      paneKey,
      isRestored,
      deadline,
      this.deps.now,
      () =>
        outcomes.markTerminalOutcomeUnhydrated(
          this.outcomeByPane,
          paneKey,
          row.stateStartedAt,
          isRestored
        )
    )
    const account = pane ? terminal.paneAccount(pane) : undefined
    const onwardAccount = pane
      ? resolveTerminalOnwardAccount(onward, adapter, pane, account)
      : undefined
    if (!pane || account === undefined || (onward && !onwardAccount)) {
      return UNMOVED
    }
    outcomes.markTerminalOutcomeResolvedAccount(this.outcomeByPane, paneKey, row.stateStartedAt)
    const turnEndedAt = row.mainAgent?.stateStartedAt ?? row.stateStartedAt
    const isCurrent = () =>
      !this.disposed &&
      isTerminalPaneCurrent(
        this.deps,
        isAgentPaneIdlePhase,
        terminal,
        paneKey,
        pane,
        row.stateStartedAt
      )
    const resetAt = cutCooldownResetAt({ resetsAt: limit.resetsAt, turnEndedAt }, now)
    const base = {
      paneKey,
      row,
      adapter,
      pane,
      account,
      limit,
      turnEndedAt,
      resetAt,
      onward,
      deps: this.deps,
      deadline
    }
    if (
      !prepareTerminalLimitEligibility({
        ...base,
        isWake,
        now,
        isCurrent,
        clearWaiting: () => this.waiting.clear(paneKey)
      })
    ) {
      return UNMOVED
    }
    let originalCut: AutomaticAccountSwitchCut['cut'] | undefined = onward?.originalCut
    const switched = await joinOrRunTerminalSwitch({
      ...base,
      inFlightMap: this.inFlightSwitchByProvider,
      onwardAccount: onwardAccount ?? undefined,
      isCurrent,
      setOriginalCut: (c) => (originalCut ??= c)
    })
    return switched.aborted
      ? UNMOVED
      : finishTerminalLimitMove({
          ...base,
          isWake,
          isCurrent,
          originalCut,
          switched,
          pendingOnwardByPane: this.pendingOnwardByPane,
          retainWaiting: () =>
            !onward &&
            terminal.resumes &&
            !pane.cannotFollow &&
            isCurrent() &&
            this.waiting.retainIfEligible(adapter, pane, row, limit, account, turnEndedAt),
          clearWaiting: (k) => this.waiting.clear(k),
          notifyAvailabilityChanged: (p, ex) => this.notifyAvailabilityChanged(p, ex)
        })
  }
}
