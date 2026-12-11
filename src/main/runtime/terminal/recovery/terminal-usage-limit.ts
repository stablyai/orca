import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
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
import { hostCooldownAccountKey } from '../../../providers/accounts/next-account-resolution'
import {
  runTrackedTerminalAccountSwitch,
  trackTerminalSwitchContinued
} from '../../../telemetry/automatic-account-switch-telemetry'
import {
  isAgentPaneIdlePhase,
  TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS,
  type AutomaticPaneMover
} from '../../session-lifecycle/projection/automatic-pane-move'

export type TerminalLimitSwitchOutcome =
  | { outcome: 'moved'; continued: boolean }
  | { outcome: 'unmoved'; reasonText?: string }
  | { outcome: 'superseded' }

export type TerminalUsageLimitDeps = {
  isSwitchingEnabled: () => boolean
  adapters: () => ReadonlyMap<AutomaticSwitchProvider, AutomaticSwitchAdapter>
  paneMover: () => AutomaticPaneMover
  hostLaunchHome: (provider: AutomaticSwitchProvider) => Promise<AgentSessionAccountHome | null>
  readHookRow: (paneKey: string) => AgentStatusIpcPayload | null
  phaseOf: (paneKey: string) => AgentPhase
  readCooldowns: (provider: AutomaticSwitchProvider) => Readonly<Record<string, number>> | undefined
  now: () => number
}

const UNMOVED: TerminalLimitSwitchOutcome = { outcome: 'unmoved' }

const isAccountSpent = (
  adapter: AutomaticSwitchAdapter,
  accountId: string | null,
  cooldowns: Readonly<Record<string, number>> | undefined,
  now: number
): boolean =>
  adapter.terminal?.isAccountSpent
    ? adapter.terminal.isAccountSpent(accountId, cooldowns, now)
    : (adapter.provider === 'claude' || adapter.provider === 'codex') &&
      (cooldowns?.[hostCooldownAccountKey(adapter.provider, accountId)] ?? 0) > now

/** Event-driven terminal usage-limit trigger and spent-account turn-end mover. */
export class TerminalUsageLimit {
  private readonly outcomeByPane = new Map<
    string,
    { stateStartedAt: number; promise: Promise<TerminalLimitSwitchOutcome>; superseded?: true }
  >()
  private readonly settledOutcomeKeys = new Set<string>()
  private readonly inFlightSwitchByProvider = new Map<
    AutomaticSwitchProvider,
    Promise<AutomaticAccountSwitchResult | undefined>
  >()
  private sawEnabled = false
  constructor(private readonly deps: TerminalUsageLimitDeps) {}

  observe(change: AgentPaneChange): void {
    const beganWorking =
      (change.kind === 'moved' && change.to === 'working') ||
      (change.kind === 'seeded' && change.fromTitle && change.phase === 'working')
    const previousStop = beganWorking ? this.outcomeByPane.get(change.paneKey) : undefined
    // A working title can arrive before the replacement's hook row.
    if (previousStop && !this.deps.readHookRow(change.paneKey)) {
      previousStop.superseded = true
    }
    const isTurnEnd =
      change.kind === 'moved' &&
      isAgentPaneIdlePhase(change.to) &&
      !isAgentPaneIdlePhase(change.from)
    const isRestored =
      change.kind === 'seeded' && !change.fromTitle && isAgentPaneIdlePhase(change.phase)
    if (!this.deps.isSwitchingEnabled()) {
      // Avoid constructing the lazy switch runtime when switching has never been enabled.
      if (this.sawEnabled) {
        this.sawEnabled = false
        this.deps.paneMover()?.clearHolderSnapshots()
      }
      return
    }
    this.sawEnabled = true
    if ((!isTurnEnd && !isRestored) || change.workspace.sshHostId !== null) {
      return
    }
    const row = this.deps.readHookRow(change.paneKey)
    const adapter =
      row && !row.structuredHost && !row.providerSessionOnly && row.agentType
        ? this.adapterForAgent(row.agentType)
        : undefined
    const now = this.deps.now()
    const limit = row && adapter?.terminal ? (adapter.terminal.limit?.(row, now) ?? null) : null
    const cooldowns = adapter ? this.deps.readCooldowns(adapter.provider) : undefined
    const hasCooling =
      cooldowns !== undefined && Object.values(cooldowns).some((u) => Number.isFinite(u) && u > now)
    // Cheap exit before any pane lookup or account snapshot read.
    if (
      !row ||
      !adapter?.terminal ||
      (!limit && !hasCooling) ||
      this.outcomeByPane.get(change.paneKey)?.stateStartedAt === row.stateStartedAt
    ) {
      return
    }
    const promise = this.handle(change.paneKey, row, adapter, limit, now)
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
      this.outcomeByPane.set(change.paneKey, { stateStartedAt: row.stateStartedAt, promise })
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
    for (const adapter of this.deps.adapters().values()) {
      if (adapter.terminal?.agents.some((agent) => agent === agentType)) {
        return adapter
      }
    }
    return undefined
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
      isAccountSpent(adapter, account, this.deps.readCooldowns(adapter.provider), this.deps.now())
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
          const transcriptPath = pane.session?.transcriptPath
          return runTrackedTerminalAccountSwitch(adapter.provider, () =>
            adapter.switch({
              provider: adapter.provider,
              hostId: LOCAL_EXECUTION_HOST_ID,
              cuts: [
                {
                  id: `terminal:${paneKey}`,
                  subject: {
                    kind: 'terminal',
                    paneKey,
                    ptyId: pane.pty.ptyId,
                    ...(transcriptPath && { transcriptPath }),
                    ...(row.model && { model: row.model }),
                    resumes: terminal.resumes && !pane.cannotFollow
                  },
                  cut: {
                    chain: 0,
                    turnItemId: String(turnEndedAt),
                    turnEndedAt,
                    ...(limit.resetsAt !== undefined && { resetsAt: limit.resetsAt })
                  },
                  home,
                  ...(account !== null && { launchedAccountId: account })
                }
              ],
              isCurrent,
              commitAtCut: async (_trigger, run) => (isCurrent() ? run() : undefined)
            })
          )
        })()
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
      if (result && 'reasons' in result) {
        const reason = result.reasons[0]?.reason
        const reasonText = reason && automaticAccountSwitchReasonText(reason, adapter.label)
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
