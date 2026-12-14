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
import {
  isTerminalPaneAccountsWarm,
  warmTerminalPaneAccounts
} from '../identity/terminal-pane-account-registry'
import {
  isTerminalOutcomeHandled,
  markTerminalOutcomeUnhydrated,
  seededLocalPaneChange,
  trackTerminalOutcome,
  type TerminalOutcomeEntry
} from './terminal-outcome-tracking'

export type { TerminalLimitSwitchOutcome, TerminalUsageLimitDeps }
import {
  isAgentPaneIdlePhase,
  type AutomaticPaneMover
} from '../../session-lifecycle/projection/automatic-pane-move'
const UNMOVED: TerminalLimitSwitchOutcome = { outcome: 'unmoved' }

/** Event-driven terminal usage-limit trigger and spent-account turn-end mover. */
export class TerminalUsageLimit {
  private readonly outcomeByPane = new Map<string, TerminalOutcomeEntry>()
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
      isTerminalOutcomeHandled(this.outcomeByPane.get(change.paneKey), eligibleRow)
    ) {
      return
    }
    trackTerminalOutcome(
      this.outcomeByPane,
      this.settledOutcomeKeys,
      change.paneKey,
      eligibleRow,
      this.handle(change.paneKey, eligibleRow, adapter, limit, now, undefined, isRestored),
      limit !== null
    )
  }

  reconcileHydratedPane(paneKey: string): void {
    const phase = this.deps.phaseOf(paneKey)
    if (isAgentPaneIdlePhase(phase)) {
      this.observe(seededLocalPaneChange(paneKey, phase, this.deps.now()))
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
    const adapter = row.agentType ? this.adapterForAgent(row.agentType) : undefined
    const limit = adapter?.terminal?.limit?.(row, now) ?? null
    return adapter && limit ? { provider: adapter.provider, label: adapter.label, limit } : null
  }

  private adapterForAgent(t: string): AutomaticSwitchAdapter | undefined {
    return [...this.deps.adapters().values()].find((a) => a.terminal?.agents.some((x) => x === t))
  }

  private async handle(
    paneKey: string,
    row: AgentStatusIpcPayload,
    adapter: AutomaticSwitchAdapter,
    limit: AutomaticSwitchTerminalLimit | null,
    now: number,
    onward?: ActiveTerminalOnward,
    isRestored?: boolean
  ): Promise<TerminalLimitSwitchOutcome> {
    const terminal = adapter.terminal!
    if (isRestored && !isTerminalPaneAccountsWarm()) {
      await warmTerminalPaneAccounts()
    }
    const pane = terminal.paneForKey
      ? terminal.paneForKey(paneKey)
      : ((await terminal.panes()).find((c) => c.paneKey === paneKey) ?? null)
    if (!pane) {
      markTerminalOutcomeUnhydrated(this.outcomeByPane, paneKey, row.stateStartedAt, isRestored)
      return UNMOVED
    }
    const account = terminal.paneAccount(pane)
    const onwardAccount = resolveTerminalOnwardAccount(onward, adapter, pane, account)
    if (account === undefined || (onward && !onwardAccount)) {
      return UNMOVED
    }
    const mover = this.deps.paneMover()
    let limitMove: ReturnType<AutomaticPaneMover['noteLimitedPane']> | undefined
    const moveIfSpent = (continueAfterLimit: boolean) =>
      moveTerminalPaneIfSpent({
        paneKey,
        adapter,
        pane,
        account,
        mover,
        deps: this.deps,
        limitMove,
        continueAfterLimit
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
      const resetAt = cutCooldownResetAt({ resetsAt: limit.resetsAt, turnEndedAt }, now)
      const fresh =
        Number.isFinite(after) && turnEndedAt > after && turnEndedAt <= now && resetAt > now
      // A busy pane can stay on the old login after a manual switch. Only that login was refused.
      if (!onward && fresh && terminal.hostAccount() !== account && isCurrent()) {
        terminal.noteOffHostLimit?.(account, resetAt, now)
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
          result = await inFlight
          if (attempt === 0) {
            continue
          }
          break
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
          setOriginalCut: (c) => (originalCut ??= c)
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
      if (reasonOutcome) {
        return reasonOutcome
      }
      await mover.whenIdle(adapter.provider)
      const outcome = await moveIfSpent(true)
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
