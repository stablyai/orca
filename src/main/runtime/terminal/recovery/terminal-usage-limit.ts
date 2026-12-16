import { isFreshTerminalLimit, noteFreshOffHostLimit } from './terminal-usage-limit-cooldown'
import { terminalPaneStaysOutcome } from './terminal-usage-limit-stays'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { automaticSwitchCutIdentity } from '../../../providers/accounts/automatic-account-switch'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { cutCooldownResetAt } from '../../../../shared/settings/host-owned-settings'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import type {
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
  terminalCut,
  isTerminalPaneCurrent,
  terminalSwitchReasonOutcome,
  type TerminalLimitSwitchOutcome,
  type TerminalUsageLimitDeps
} from './terminal-usage-limit-detect'
import {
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
  TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS as WAIT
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
    const cooldowns = adapter ? this.deps.readCooldowns(adapter.provider) : undefined
    const hasCooling =
      cooldowns !== undefined && Object.values(cooldowns).some((u) => Number.isFinite(u) && u > now)
    if (eligibleRow && adapter?.terminal && (onward || limit || hasCooling)) {
      const failed = limit ?? (onward ? {} : null)
      const result = this.handle(change.paneKey, eligibleRow, adapter, failed, now, onward)
      this.track(change.paneKey, eligibleRow, result, !!failed)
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
    return adapter && limit && !limit.cause
      ? { provider: adapter.provider, label: adapter.label, limit }
      : null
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
    pending: ActiveTerminalOnward | null
  ): Promise<TerminalLimitSwitchOutcome> {
    const terminal = adapter.terminal!
    const pane = terminal.paneForKey
      ? terminal.paneForKey(paneKey)
      : ((await withTimeout(terminal.panes(), WAIT, [])).find((c) => c.paneKey === paneKey) ?? null)
    const account = pane ? terminal.paneAccount(pane) : undefined
    const onwardAccount =
      pane && resolveTerminalOnwardAccount(pending ?? undefined, adapter, pane, account)
    const onward = onwardAccount === null ? null : pending
    if (!pane || account === undefined || (onward && !onwardAccount)) {
      return UNMOVED
    }
    const stays = terminalPaneStaysOutcome(adapter, row, pane, limit)
    if (stays) {
      return stays
    }
    const agy = adapter.provider === 'antigravity'
    const mover = this.deps.paneMover()
    const move = { paneKey, adapter, pane, account, mover, deps: this.deps }
    if (!limit) {
      return moveTerminalPaneIfSpent({ ...move, continueAfterLimit: false, limitMove: undefined })
    }
    const limitMove = mover.noteLimitedPane(adapter.provider, paneKey)
    try {
      const turnEndedAt = row.mainAgent?.stateStartedAt ?? row.stateStartedAt
      const isCurrent = () =>
        isTerminalPaneCurrent(this.deps, isAgentPaneIdlePhase, terminal, pane, row.stateStartedAt)
      const prediction = limit.cause === 'prediction-denied'
      const resetAt = cutCooldownResetAt({ resetsAt: limit.resetsAt, turnEndedAt }, now)
      const fresh = isFreshTerminalLimit(adapter, turnEndedAt, resetAt, now, prediction)
      limitMove.canMove = () => {
        const target = terminal.hostAccount()
        return (
          isCurrent() &&
          terminal.paneAccount(pane) === account &&
          (!agy || !!target) &&
          adapter.targetHold?.(target, limit.group, this.deps.now()) === undefined
        )
      }
      const originalCut = onward?.originalCut ?? terminalCut(turnEndedAt, limit)
      let result: AutomaticAccountSwitchResult | undefined
      for (
        let attempt = 0;
        attempt < 2 && result === undefined && terminal.hostAccount() === account;
        attempt++
      ) {
        const inFlight = this.inFlightSwitchByProvider.get(adapter.provider)
        if (inFlight) {
          result = await inFlight
          continue
        }
        if ((!onward && !fresh) || !isCurrent()) {
          return UNMOVED
        }
        const switchPromise = runTerminalSwitch({
          ...move,
          row,
          limit,
          turnEndedAt,
          onward: onward ?? undefined,
          onwardAccount: onwardAccount ?? undefined,
          hostLaunchHome: this.deps.hostLaunchHome,
          isCurrent
        })
        // Antigravity serializes per service and evaluates each pane's own quota group.
        if (!agy) {
          this.inFlightSwitchByProvider.set(adapter.provider, switchPromise)
        }
        try {
          result = await switchPromise
        } finally {
          if (this.inFlightSwitchByProvider.get(adapter.provider) === switchPromise) {
            this.inFlightSwitchByProvider.delete(adapter.provider)
          }
        }
        break
      }
      const denied = prediction || onward?.cause === 'quota'
      const reason = terminalSwitchReasonOutcome(result, adapter.label, denied)
      const recordLimit = () =>
        fresh &&
        (!onward || onward.cause === 'quota') &&
        terminal.hostAccount() !== account &&
        (isCurrent() || !!limitMove.followupAccepted) &&
        noteFreshOffHostLimit(adapter, account, limit, turnEndedAt, resetAt, this.deps.now())
      const recorded = recordLimit()
      const idle = mover.whenIdle(adapter.provider).then(() => true)
      if (!(await withTimeout(idle, WAIT, false)) && !limitMove.followupAccepted) {
        return UNMOVED
      }
      const freshLimit = recorded || recordLimit()
      if (reason && !freshLimit && !limitMove.followupAccepted) {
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
      const outcome = await moveTerminalPaneIfSpent({
        ...move,
        limitMove,
        continueAfterLimit: true,
        group: limit.group,
        acknowledgedSwitch: ack || freshLimit,
        canMove: isCurrent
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
      trackTerminalSwitchContinued(adapter.provider, result, outcome, this.deps.now() - turnEndedAt)
      return outcome
    } finally {
      mover.unnoteLimitedPane(adapter.provider, paneKey, limitMove)
    }
  }
}
