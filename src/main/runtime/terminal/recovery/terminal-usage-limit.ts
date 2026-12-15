import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { cutCooldownResetAt } from '../../../../shared/settings/host-owned-settings'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import type {
  AutomaticAccountSwitchCut,
  AutomaticAccountSwitchResult,
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalLimit
} from '../../../providers/accounts/automatic-switch-adapter'
import { trackTerminalSwitchContinued } from '../../../telemetry/automatic-account-switch-telemetry'
import { AutomaticSwitchLimitReachedDeduper } from '../../../telemetry/automatic-account-switch-limit-telemetry'
import {
  noteDisabledOrRemoteTerminalLimit,
  noteLocalTerminalLimit,
  observeTerminalLimitGate,
  runSerializedTerminalSwitch,
  terminalSwitchReasonOutcome,
  type TerminalLimitSwitchOutcome,
  type TerminalUsageLimitDeps
} from './terminal-usage-limit-detect'
import {
  isTerminalPaneCurrent,
  maybeRememberTerminalOnward,
  moveTerminalPaneIfSpent,
  resolveTerminalOnwardAccount,
  runTerminalSwitch,
  takeTerminalOnward,
  type ActiveTerminalOnward,
  type PendingTerminalOnward
} from './terminal-usage-limit-onward'
import { trackTerminalOutcome } from './terminal-outcome-tracking'

export type { TerminalLimitSwitchOutcome, TerminalUsageLimitDeps }

import {
  isAgentPaneIdlePhase,
  type AutomaticPaneMover
} from '../../session-lifecycle/projection/automatic-pane-move'

const UNMOVED: TerminalLimitSwitchOutcome = { outcome: 'unmoved' }

/** Event-driven terminal usage-limit trigger and spent-account turn-end mover. */
export class TerminalUsageLimit {
  private readonly outcomeByPane = new Map<
    string,
    { stateStartedAt: number; promise: Promise<TerminalLimitSwitchOutcome>; superseded?: true }
  >()
  private readonly settledOutcomeKeys = new Set<string>()
  private readonly pendingOnwardByPane = new Map<string, PendingTerminalOnward>()
  private readonly inFlightSwitchByProvider = new Map<
    AutomaticSwitchProvider,
    Promise<AutomaticAccountSwitchResult | undefined>
  >()
  private readonly limitReached = new AutomaticSwitchLimitReachedDeduper()
  private readonly startedAt: number
  private sawEnabled = false
  constructor(private readonly deps: TerminalUsageLimitDeps) {
    this.startedAt = deps.now()
  }

  private track(
    paneKey: string,
    row: AgentStatusIpcPayload,
    p: Promise<TerminalLimitSwitchOutcome>,
    isLimit: boolean
  ) {
    trackTerminalOutcome(this.outcomeByPane, this.settledOutcomeKeys, paneKey, row, p, isLimit)
  }

  observe(change: AgentPaneChange): void {
    const beganWorking =
      (change.kind === 'moved' && change.to === 'working') ||
      (change.kind === 'seeded' && change.fromTitle && change.phase === 'working')
    const previousStop = beganWorking ? this.outcomeByPane.get(change.paneKey) : undefined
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
    if (
      eligibleRow &&
      this.outcomeByPane.get(change.paneKey)?.stateStartedAt === eligibleRow.stateStartedAt
    ) {
      return
    }
    const limit =
      eligibleRow && adapter?.terminal ? (adapter.terminal.limit?.(eligibleRow, now) ?? null) : null
    if (isRestored && limit?.cause === 'prediction-denied') {
      return
    }
    const onward = isTurnEnd
      ? takeTerminalOnward(this.pendingOnwardByPane, change.paneKey, eligibleRow, adapter, limit)
      : null
    if (onward && eligibleRow && adapter) {
      this.track(
        change.paneKey,
        eligibleRow,
        this.handle(change.paneKey, eligibleRow, adapter, limit ?? {}, now, onward),
        true
      )
      return
    }
    noteLocalTerminalLimit(
      this.limitReached,
      change.paneKey,
      eligibleRow,
      adapter,
      limit,
      this.startedAt,
      isTurnEnd
    )
    const cooldowns = adapter ? this.deps.readCooldowns(adapter.provider) : undefined
    const hasCooling =
      cooldowns !== undefined && Object.values(cooldowns).some((u) => Number.isFinite(u) && u > now)
    if (eligibleRow && adapter?.terminal && (limit || hasCooling)) {
      this.track(
        change.paneKey,
        eligibleRow,
        this.handle(change.paneKey, eligibleRow, adapter, limit, now),
        limit !== null
      )
    }
  }

  awaitLimitSwitch(
    paneKey: string,
    stateStartedAt: number
  ): Promise<TerminalLimitSwitchOutcome> | null {
    const entry = this.outcomeByPane.get(paneKey)
    return entry?.stateStartedAt === stateStartedAt
      ? entry.promise.then((outcome) => (entry.superseded ? { outcome: 'superseded' } : outcome))
      : null
  }
  classifyLimit(row: AgentStatusIpcPayload, now: number) {
    const adapter = row.agentType ? this.adapterForAgent(row.agentType) : undefined
    const limit = adapter?.terminal?.limit?.(row, now) ?? null
    return adapter && limit ? { provider: adapter.provider, label: adapter.label, limit } : null
  }
  private adapterForAgent(agentType: string): AutomaticSwitchAdapter | undefined {
    return [...this.deps.adapters().values()].find((a) =>
      a.terminal?.agents.some((agent) => agent === agentType)
    )
  }

  private async handle(
    paneKey: string,
    row: AgentStatusIpcPayload,
    adapter: AutomaticSwitchAdapter,
    limit: AutomaticSwitchTerminalLimit | null,
    now: number,
    onward?: ActiveTerminalOnward
  ): Promise<TerminalLimitSwitchOutcome> {
    const terminal = adapter.terminal!
    const pane = terminal.paneForKey
      ? terminal.paneForKey(paneKey)
      : ((await terminal.panes()).find((c) => c.paneKey === paneKey) ?? null)
    const account = pane ? terminal.paneAccount(pane) : undefined
    const onwardAccount = pane && resolveTerminalOnwardAccount(onward, adapter, pane, account)
    if (!pane || account === undefined || (onward && !onwardAccount)) {
      return UNMOVED
    }
    if (
      adapter.provider === 'antigravity' &&
      row.providerSession &&
      row.providerSession.id !== pane.session?.id
    ) {
      return UNMOVED
    }
    const mover = this.deps.paneMover()
    let limitMove: ReturnType<AutomaticPaneMover['noteLimitedPane']> | undefined
    const moveIfSpent = (
      continueAfterLimit: boolean,
      acknowledgedSwitch?: boolean,
      canMove?: () => boolean
    ) =>
      moveTerminalPaneIfSpent({
        paneKey,
        adapter,
        pane,
        account,
        mover,
        deps: this.deps,
        limitMove,
        continueAfterLimit,
        acknowledgedSwitch,
        canMove
      })
    if (limit === null) {
      return moveIfSpent(false)
    }
    limitMove = mover.noteLimitedPane(adapter.provider, paneKey)
    try {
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
      const isPredictionDenied = limit.cause === 'prediction-denied'
      const resetAt = cutCooldownResetAt({ resetsAt: limit.resetsAt, turnEndedAt }, now)
      const fresh =
        Number.isFinite(after) &&
        turnEndedAt > after &&
        turnEndedAt <= now &&
        (isPredictionDenied || resetAt > now)
      if (
        !onward &&
        !isPredictionDenied &&
        fresh &&
        terminal.hostAccount() !== account &&
        isCurrent()
      ) {
        terminal.noteOffHostLimit?.(account, resetAt, now)
      }
      let originalCut: AutomaticAccountSwitchCut['cut'] | undefined = onward?.originalCut
      const { result, aborted } = await runSerializedTerminalSwitch(
        this.inFlightSwitchByProvider,
        adapter.provider,
        terminal.hostAccount,
        account,
        () => (Boolean(onward) || fresh) && isCurrent(),
        () =>
          runTerminalSwitch({
            paneKey,
            pane,
            row,
            adapter,
            limit,
            turnEndedAt,
            account,
            onward,
            onwardAccount: onwardAccount ?? undefined,
            hostLaunchHome: this.deps.hostLaunchHome,
            isCurrent,
            setOriginalCut: (c) => (originalCut ??= c)
          })
      )
      if (aborted) {
        return UNMOVED
      }
      const reasonOutcome = terminalSwitchReasonOutcome(
        result,
        adapter.label,
        isPredictionDenied || onward?.cause === 'quota'
      )
      if (reasonOutcome) {
        return reasonOutcome
      }
      const ack = adapter.provider === 'antigravity' && !!result && 'movedTo' in result
      const outcome = await moveIfSpent(true, ack, isCurrent)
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
      trackTerminalSwitchContinued(adapter.provider, result, outcome, this.deps.now() - turnEndedAt)
      return outcome
    } finally {
      mover.unnoteLimitedPane(adapter.provider, paneKey, limitMove)
    }
  }
}
