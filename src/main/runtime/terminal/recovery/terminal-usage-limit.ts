import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { cutCooldownResetAt } from '../../../../shared/settings/host-owned-settings'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import type {
  AutomaticAccountSwitchCut,
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalLimit
} from '../../../providers/accounts/automatic-switch-adapter'
import { trackTerminalSwitchContinued } from '../../../telemetry/automatic-account-switch-telemetry'
import { AutomaticSwitchLimitReachedDeduper } from '../../../telemetry/automatic-account-switch-limit-telemetry'
import {
  isTerminalAccountSpent,
  noteDisabledOrRemoteTerminalLimit,
  noteLocalTerminalLimit,
  observeTerminalLimitGate,
  type TerminalLimitSwitchOutcome,
  type TerminalUsageLimitDeps
} from './terminal-usage-limit-detect'
import {
  isTerminalPaneCurrent,
  maybeRememberTerminalOnward,
  moveLimitedTerminalPane,
  resolveTerminalOnwardAccount,
  takeTerminalOnward,
  terminalSwitchReasonOutcome,
  type ActiveTerminalOnward,
  type PendingTerminalOnward
} from './terminal-usage-limit-onward'
import {
  joinOrRunTerminalSwitch,
  resolveWarmTerminalPane,
  type InFlightTerminalSwitch
} from './terminal-usage-limit-join'
import * as outcomes from './terminal-outcome-tracking'

export type { TerminalLimitSwitchOutcome, TerminalUsageLimitDeps }
import {
  isAgentPaneIdlePhase,
  TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS
} from '../../session-lifecycle/projection/automatic-pane-move'
const UNMOVED: TerminalLimitSwitchOutcome = { outcome: 'unmoved' }

/** Event-driven terminal usage-limit trigger and spent-account turn-end mover. */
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

  observe(change: AgentPaneChange): void {
    const previousStop =
      (change.kind === 'moved' && change.to === 'working') ||
      (change.kind === 'seeded' && change.fromTitle && change.phase === 'working')
        ? this.outcomeByPane.get(change.paneKey)
        : undefined
    // A working title can arrive before the replacement's hook row.
    if (previousStop && !this.deps.readHookRow(change.paneKey)) {
      previousStop.superseded = true
    }
    const { isTurnEnd, isRestored } = observeTerminalLimitGate(change, isAgentPaneIdlePhase)
    const switchingEnabled = this.deps.isSwitchingEnabled()
    if (!switchingEnabled && this.sawEnabled) {
      this.sawEnabled = false
      this.pendingOnwardByPane.clear()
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
    const eligibleRow =
      row && !row.structuredHost && !row.providerSessionOnly && row.agentType ? row : null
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
    const adapter = eligibleRow ? this.adapterForAgent(eligibleRow.agentType!) : undefined
    const onward = isTurnEnd
      ? takeTerminalOnward(this.pendingOnwardByPane, change.paneKey, eligibleRow, adapter)
      : null
    if (onward && eligibleRow && adapter) {
      outcomes.trackTerminalOutcome(
        this.outcomeByPane,
        this.settledOutcomeKeys,
        change.paneKey,
        eligibleRow,
        () => this.handle(change.paneKey, eligibleRow, adapter, {}, now, onward),
        true
      )
      return
    }
    const limit =
      eligibleRow && adapter?.terminal ? (adapter.terminal.limit?.(eligibleRow, now) ?? null) : null
    noteLocalTerminalLimit(
      this.limitReached,
      change.paneKey,
      eligibleRow,
      adapter,
      limit,
      this.startedAt,
      isTurnEnd
    )
    // Cheap exit before any pane lookup or account snapshot read: only own typed limits act.
    if (
      !eligibleRow ||
      !adapter?.terminal ||
      limit === null ||
      outcomes.isTerminalOutcomeHandled(this.outcomeByPane.get(change.paneKey), eligibleRow)
    ) {
      return
    }
    outcomes.trackTerminalOutcome(
      this.outcomeByPane,
      this.settledOutcomeKeys,
      change.paneKey,
      eligibleRow,
      () => this.handle(change.paneKey, eligibleRow, adapter, limit, now, undefined, isRestored),
      true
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

  private async handle(
    paneKey: string,
    row: AgentStatusIpcPayload,
    adapter: AutomaticSwitchAdapter,
    limit: AutomaticSwitchTerminalLimit,
    now: number,
    onward?: ActiveTerminalOnward,
    isRestored?: boolean
  ): Promise<TerminalLimitSwitchOutcome> {
    const terminal = adapter.terminal!
    const deadline = now + (this.deps.attemptTimeoutMs ?? TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS)
    const resolved = await resolveWarmTerminalPane(
      terminal,
      paneKey,
      Boolean(isRestored),
      deadline,
      this.deps.now
    )
    if (resolved.timedOut || !resolved.pane) {
      if (!resolved.timedOut) {
        outcomes.markTerminalOutcomeUnhydrated(
          this.outcomeByPane,
          paneKey,
          row.stateStartedAt,
          isRestored
        )
      }
      return UNMOVED
    }
    const pane = resolved.pane
    const account = terminal.paneAccount(pane)
    const onwardAccount = resolveTerminalOnwardAccount(onward, adapter, pane, account)
    if (account === undefined || (onward && !onwardAccount)) {
      return UNMOVED
    }
    outcomes.markTerminalOutcomeResolvedAccount(this.outcomeByPane, paneKey, row.stateStartedAt)
    const turnEndedAt = row.mainAgent?.stateStartedAt ?? row.stateStartedAt
    const after = adapter.after()
    const isCurrent = () =>
      isTerminalPaneCurrent(
        this.deps,
        isAgentPaneIdlePhase,
        terminal,
        paneKey,
        pane,
        row.stateStartedAt
      )
    if (!onward && !(Number.isFinite(after) && turnEndedAt > after && turnEndedAt <= now)) {
      return UNMOVED
    }
    const resetAt = cutCooldownResetAt({ resetsAt: limit.resetsAt, turnEndedAt }, now)
    if (
      !onward &&
      resetAt <= now &&
      !isTerminalAccountSpent(
        adapter,
        account,
        this.deps.readCooldowns(adapter.provider),
        now,
        limit.group
      )
    ) {
      return UNMOVED
    }
    // A busy pane can stay on the old login after a switch. Record its expiry without rotating host.
    if (!onward && resetAt > now && terminal.hostAccount() !== account && isCurrent()) {
      terminal.noteOffHostLimit?.(account, resetAt, now)
    }
    let originalCut: AutomaticAccountSwitchCut['cut'] | undefined = onward?.originalCut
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
      isCurrent,
      deadline,
      setOriginalCut: (c) => (originalCut ??= c)
    })
    if (switched.aborted) {
      return UNMOVED
    }
    const reasonOutcome = terminalSwitchReasonOutcome(switched.result, adapter.label)
    if (reasonOutcome) {
      return reasonOutcome
    }
    if (!isCurrent()) {
      return UNMOVED
    }
    const { outcome } = await moveLimitedTerminalPane({
      adapter,
      pane,
      account,
      limit,
      mover: this.deps.paneMover(),
      deps: this.deps,
      deadline,
      isCurrent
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
      row.stateStartedAt
    )
    trackTerminalSwitchContinued(
      adapter.provider,
      switched.result,
      outcome,
      this.deps.now() - turnEndedAt
    )
    return outcome
  }
}
