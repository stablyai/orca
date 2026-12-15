import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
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
  isFreshTerminalLimit,
  noteDisabledOrRemoteTerminalLimit,
  noteLocalTerminalLimit,
  observeTerminalLimitGate,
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
  terminalSwitchReasonOutcome,
  type ActiveTerminalOnward,
  type PendingTerminalOnward
} from './terminal-usage-limit-onward'
import { trackTerminalOutcome } from './terminal-outcome-tracking'

export type { TerminalLimitSwitchOutcome, TerminalUsageLimitDeps }

import {
  isAgentPaneIdlePhase,
  TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS,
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

  observe(change: AgentPaneChange): void {
    const beganWorking =
      (change.kind === 'moved' && change.to === 'working') ||
      (change.kind === 'seeded' && change.fromTitle && change.phase === 'working')
    const previousStop = beganWorking ? this.outcomeByPane.get(change.paneKey) : undefined
    // A working title can arrive before the replacement's hook row.
    if (previousStop && !this.deps.readHookRow(change.paneKey)) {
      previousStop.superseded = true
    }
    const { isTurnEnd, isRestored } = observeTerminalLimitGate(change, isAgentPaneIdlePhase)
    const switchingEnabled = this.deps.isSwitchingEnabled()
    if (!switchingEnabled) {
      // Avoid constructing the lazy switch runtime when switching has never been enabled.
      if (this.sawEnabled) {
        this.sawEnabled = false
        this.pendingOnwardByPane.clear()
        this.deps.paneMover()?.clearHolderSnapshots()
      }
    } else {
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
      trackTerminalOutcome(
        this.outcomeByPane,
        this.settledOutcomeKeys,
        change.paneKey,
        eligibleRow,
        this.handle(change.paneKey, eligibleRow, adapter, {}, now, onward),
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
    const cooldowns = adapter ? this.deps.readCooldowns(adapter.provider) : undefined
    const hasCooling =
      cooldowns !== undefined && Object.values(cooldowns).some((u) => Number.isFinite(u) && u > now)
    // Cheap exit before any pane lookup or account snapshot read.
    if (
      !eligibleRow ||
      !adapter?.terminal ||
      (!limit && !hasCooling) ||
      this.outcomeByPane.get(change.paneKey)?.stateStartedAt === eligibleRow.stateStartedAt
    ) {
      return
    }
    trackTerminalOutcome(
      this.outcomeByPane,
      this.settledOutcomeKeys,
      change.paneKey,
      eligibleRow,
      this.handle(change.paneKey, eligibleRow, adapter, limit, now),
      limit !== null
    )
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
      : (await terminal.panes()).find((c) => c.paneKey === paneKey)
    const account = pane ? terminal.paneAccount(pane) : undefined
    const onwardAccount = pane && resolveTerminalOnwardAccount(onward, adapter, pane, account)
    if (!pane || account === undefined || (onward && !onwardAccount)) {
      return UNMOVED
    }
    const mover = this.deps.paneMover()
    let limitMove: ReturnType<AutomaticPaneMover['noteLimitedPane']> | undefined
    const moveIfSpent = (freshLimit = false) =>
      moveTerminalPaneIfSpent({
        paneKey,
        adapter,
        pane,
        account,
        mover,
        deps: this.deps,
        limitMove,
        freshLimit,
        group: limit?.group,
        continueAfterLimit: limit !== null
      })
    if (limit === null) {
      return moveIfSpent()
    }
    limitMove = mover.noteLimitedPane(adapter.provider, paneKey)
    try {
      const turnEndedAt = row.mainAgent?.stateStartedAt ?? row.stateStartedAt
      const isCurrent = () => isTerminalPaneCurrent(this.deps, terminal, pane, row.stateStartedAt)
      const resetAt = cutCooldownResetAt({ resetsAt: limit.resetsAt, turnEndedAt }, now)
      const fresh = isFreshTerminalLimit(adapter, turnEndedAt, resetAt, now)
      limitMove.canMove = () => {
        const target = terminal.hostAccount()
        return (
          isCurrent() &&
          terminal.paneAccount(pane) === account &&
          (adapter.provider !== 'antigravity' || !!target) &&
          adapter.targetHold?.(target, limit.group, this.deps.now()) === undefined
        )
      }
      let originalCut: AutomaticAccountSwitchCut['cut'] | undefined = onward?.originalCut
      let result: AutomaticAccountSwitchResult | undefined
      for (
        let attempt = 0;
        attempt < 2 && result === undefined && terminal.hostAccount() === account;
        attempt++
      ) {
        const inFlight = this.inFlightSwitchByProvider.get(adapter.provider)
        if (inFlight) {
          const joined = await withTimeoutResult(inFlight, TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS)
          if (!joined.ok) {
            return UNMOVED
          }
          result = joined.value
          continue
        }
        if ((!onward && !fresh) || !isCurrent()) {
          return UNMOVED
        }
        const switchPromise = runTerminalSwitch({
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
          setOriginalCut: (c) => {
            originalCut ??= c
          }
        })
        this.inFlightSwitchByProvider.set(adapter.provider, switchPromise)
        try {
          result = await switchPromise
        } finally {
          if (this.inFlightSwitchByProvider.get(adapter.provider) === switchPromise) {
            this.inFlightSwitchByProvider.delete(adapter.provider)
          }
        }
        break
      }
      const reasonOutcome = terminalSwitchReasonOutcome(result, adapter.label)
      if (reasonOutcome && terminal.hostAccount() === account) {
        return reasonOutcome
      }
      const waiting = mover.whenIdle(adapter.provider)
      const idle = await withTimeoutResult(waiting, TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS)
      if (!idle.ok && !limitMove.followupAccepted) {
        return UNMOVED
      }
      const at = this.deps.now()
      const currentLimit =
        !onward && fresh && isFreshTerminalLimit(adapter, turnEndedAt, resetAt, at)
      const freshLimit = currentLimit && terminal.hostAccount() !== account && isCurrent()
      if (freshLimit) {
        terminal.noteOffHostLimit?.(account, resetAt, at, limit.group)
      }
      if (reasonOutcome && !freshLimit && !limitMove.followupAccepted) {
        return reasonOutcome
      }
      const outcome = await moveIfSpent(freshLimit)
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
