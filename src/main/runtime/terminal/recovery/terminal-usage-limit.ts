import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import { cutCooldownResetAt } from '../../../../shared/settings/host-owned-settings'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import type {
  AutomaticAccountSwitchResult,
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalLimit
} from '../../../providers/accounts/automatic-switch-adapter'
import { automaticAccountSwitchReasonText } from '../../../providers/accounts/automatic-switch-reason'
import {
  runTrackedTerminalAccountSwitch,
  trackTerminalSwitchContinued
} from '../../../telemetry/automatic-account-switch-telemetry'
import { AutomaticSwitchLimitReachedDeduper } from '../../../telemetry/automatic-account-switch-limit-telemetry'
import {
  buildTerminalSwitchCut,
  isTerminalAccountSpent,
  noteDisabledOrRemoteTerminalLimit,
  noteLocalTerminalLimit,
  observeTerminalLimitGate,
  type TerminalLimitSwitchOutcome,
  type TerminalUsageLimitDeps
} from './terminal-usage-limit-detect'
import {
  isAgentPaneIdlePhase,
  TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS,
  type AutomaticPaneMover
} from '../../session-lifecycle/projection/automatic-pane-move'

export type { TerminalLimitSwitchOutcome, TerminalUsageLimitDeps }

const UNMOVED: TerminalLimitSwitchOutcome = { outcome: 'unmoved' }

/** Event-driven terminal usage-limit trigger and spent-account turn-end mover. */
export class TerminalUsageLimit {
  private readonly outcomeByPane = new Map<
    string,
    { stateStartedAt: number; promise: Promise<TerminalLimitSwitchOutcome>; superseded?: true }
  >()
  private readonly settledOutcomeKeys = new Set<string>()
  private readonly inFlightSwitchByProvider = new Map<
    AutomaticSwitchProvider,
    { account: string | null; promise: Promise<AutomaticAccountSwitchResult | undefined> }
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
        this.deps.paneMover()?.clearHolderSnapshots()
      }
    } else {
      this.sawEnabled = true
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
    const promise = this.handle(change.paneKey, eligibleRow, adapter, limit, now)
      .catch((error: unknown) => {
        console.warn('[runtime] terminal usage-limit handling failed', {
          paneKey: change.paneKey,
          error
        })
        return UNMOVED
      })
      .finally(() => {
        if (limit !== null && this.outcomeByPane.get(change.paneKey)?.promise === promise) {
          this.settledOutcomeKeys.delete(change.paneKey)
          this.settledOutcomeKeys.add(change.paneKey)
          if (this.settledOutcomeKeys.size > 64) {
            const oldest = this.settledOutcomeKeys.values().next().value!
            this.settledOutcomeKeys.delete(oldest)
            this.outcomeByPane.delete(oldest)
          }
        }
      })
    if (limit !== null) {
      this.settledOutcomeKeys.delete(change.paneKey)
      this.outcomeByPane.set(change.paneKey, {
        stateStartedAt: eligibleRow.stateStartedAt,
        promise
      })
    }
    void promise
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
    now: number
  ): Promise<TerminalLimitSwitchOutcome> {
    const terminal = adapter.terminal!
    const pane = terminal.paneForKey
      ? terminal.paneForKey(paneKey)
      : ((await terminal.panes()).find((candidate) => candidate.paneKey === paneKey) ?? null)
    const account = pane ? terminal.paneAccount(pane) : undefined
    if (!pane || account === undefined) {
      return UNMOVED
    }
    const mover = this.deps.paneMover()
    const paneMoved = (): boolean => {
      const current = terminal.paneForKey?.(paneKey)
      return Boolean(
        current &&
        current.pty.ptyId !== pane.pty.ptyId &&
        terminal.paneAccount(current) === terminal.hostAccount()
      )
    }
    const onSpentAccount = () =>
      terminal.hostAccount() !== account &&
      isTerminalAccountSpent(
        adapter,
        account,
        this.deps.readCooldowns(adapter.provider),
        this.deps.now()
      )
    let limitMove: ReturnType<AutomaticPaneMover['noteLimitedPane']> | undefined
    const moveIfSpent = async (
      continueAfterLimit: boolean
    ): Promise<TerminalLimitSwitchOutcome> => {
      const moved =
        paneMoved() ||
        (onSpentAccount() &&
          (await mover.movePane(adapter.provider, terminal, pane, { continueAfterLimit })))
      if (!moved) {
        return UNMOVED
      }
      const ptyId = continueAfterLimit ? terminal.paneForKey?.(paneKey)?.pty.ptyId : undefined
      const followup = continueAfterLimit
        ? (limitMove?.followupAccepted ?? (ptyId ? mover.followupAccepted(ptyId) : null))
        : null
      const accepted = followup
        ? await withTimeoutResult(followup, TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS)
        : null
      return { outcome: 'moved', continued: accepted?.ok === true && accepted.value }
    }
    if (limit === null) {
      return moveIfSpent(false)
    }
    limitMove = mover.noteLimitedPane(adapter.provider, paneKey)
    try {
      const turnEndedAt = row.mainAgent?.stateStartedAt ?? row.stateStartedAt
      const after = adapter.after()
      // A pane that never moves still learns why it stays after another limit moved the host.
      const stillOnAccount = () =>
        terminal.staysOnLaunchProfile === true || terminal.hostAccount() === account
      let result: AutomaticAccountSwitchResult | undefined
      for (let attempt = 0; attempt < 2 && result === undefined && stillOnAccount(); attempt++) {
        const inFlight = this.inFlightSwitchByProvider.get(adapter.provider)
        if (inFlight) {
          // Another account's switch only orders this one; its result answers a different pane.
          const shared = await inFlight.promise
          result = inFlight.account === account ? shared : undefined
          if (attempt === 0 || result === undefined) {
            continue
          }
          break
        }
        if (
          !(
            Number.isFinite(after) &&
            turnEndedAt > after &&
            turnEndedAt <= now &&
            cutCooldownResetAt({ resetsAt: limit.resetsAt, turnEndedAt }, now) > now
          )
        ) {
          return UNMOVED
        }
        const isCurrent = () =>
          this.deps.isSwitchingEnabled() &&
          isAgentPaneIdlePhase(this.deps.phaseOf(paneKey)) &&
          this.deps.readHookRow(paneKey)?.stateStartedAt === row.stateStartedAt &&
          (!terminal.paneForKey || terminal.paneForKey(paneKey)?.pty.ptyId === pane.pty.ptyId)
        if (!isCurrent()) {
          return UNMOVED
        }
        const switchPromise = (async () => {
          const home = await this.deps.hostLaunchHome(adapter.provider)
          if (!home) {
            return undefined
          }
          const cut = buildTerminalSwitchCut({
            paneKey,
            pane,
            row,
            terminal,
            turnEndedAt,
            limit,
            home,
            account
          })
          return runTrackedTerminalAccountSwitch(adapter.provider, () =>
            adapter.switch({
              provider: adapter.provider,
              hostId: LOCAL_EXECUTION_HOST_ID,
              cuts: [cut],
              isCurrent,
              commitAtCut: async (_trigger, run) => (isCurrent() ? run() : undefined)
            })
          )
        })()
        const flight = { account, promise: switchPromise }
        this.inFlightSwitchByProvider.set(adapter.provider, flight)
        try {
          result = await switchPromise
        } finally {
          if (this.inFlightSwitchByProvider.get(adapter.provider) === flight) {
            this.inFlightSwitchByProvider.delete(adapter.provider)
          }
        }
        break
      }
      if (result && 'reasons' in result) {
        const skip = result.reasons[0]
        const reasonText =
          skip &&
          automaticAccountSwitchReasonText(skip.reason, adapter.label, skip.profiles, 'worker')
        return reasonText ? { outcome: 'unmoved', reasonText } : UNMOVED
      }
      await mover.whenIdle(adapter.provider)
      const outcome = await moveIfSpent(true)
      trackTerminalSwitchContinued(adapter.provider, result, outcome, this.deps.now() - turnEndedAt)
      return outcome
    } finally {
      mover.unnoteLimitedPane(adapter.provider, paneKey, limitMove)
    }
  }
}
