import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { cutCooldownResetAt } from '../../../../shared/settings/host-owned-settings'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import type {
  AutomaticAccountSwitchResult,
  AutomaticSwitchAdapter,
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalLimit,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import { automaticAccountSwitchReasonText } from '../../../providers/accounts/automatic-switch-reason'
import {
  isAgentPaneIdlePhase,
  type AutomaticPaneMover
} from '../../session-lifecycle/projection/automatic-pane-move'

export type TerminalLimitSwitchOutcome =
  | { outcome: 'moved' }
  | { outcome: 'unmoved'; reasonText?: string }

export type TerminalUsageLimitDeps = {
  isSwitchingEnabled: () => boolean
  adapters: () => ReadonlyMap<AutomaticSwitchProvider, AutomaticSwitchAdapter>
  paneMover: () => AutomaticPaneMover
  readHookRow: (paneKey: string) => AgentStatusIpcPayload | null
  phaseOf: (paneKey: string) => AgentPhase
  readCooldowns: (provider: AutomaticSwitchProvider) => Readonly<Record<string, number>> | undefined
  emitPaneNotice: (ptyId: string, text: string | null) => void
  now: () => number
}

const UNMOVED: TerminalLimitSwitchOutcome = { outcome: 'unmoved' }
const setBounded = <K, V>(map: Map<K, V>, key: K, value: V, max: number): void => {
  map.delete(key)
  map.set(key, value)
  if (map.size > max) {
    map.delete(map.keys().next().value!)
  }
}

export const formatPaneCannotFollowNotice = (
  pane: AutomaticSwitchTerminalPane,
  context: { provider: AutomaticSwitchProvider; movedToLabel?: string; reason?: string }
): string =>
  pane.cannotFollowReason === 'agent-team'
    ? 'Claude is out of usage and the account switched. Restart the team to use the new account.'
    : `Out of usage. This session stays on its account; new sessions use ${context.movedToLabel ?? 'the next account'}.`

/** Event-driven terminal usage-limit trigger and spent-account turn-end mover. Zero timers. */
export class TerminalUsageLimit {
  private readonly pendingByPane = new Map<
    string,
    { stateStartedAt: number; promise: Promise<TerminalLimitSwitchOutcome> }
  >()
  private readonly settledByPane = new Map<
    string,
    { stateStartedAt: number; result: TerminalLimitSwitchOutcome }
  >()
  private readonly inFlightSwitchByProvider = new Map<
    AutomaticSwitchProvider,
    Promise<AutomaticAccountSwitchResult | undefined>
  >()

  constructor(private readonly deps: TerminalUsageLimitDeps) {}

  observe(change: AgentPaneChange): void {
    const isTurnEnd =
      change.kind === 'moved' &&
      isAgentPaneIdlePhase(change.to) &&
      !isAgentPaneIdlePhase(change.from)
    const isRestored =
      change.kind === 'seeded' && !change.fromTitle && isAgentPaneIdlePhase(change.phase)
    if (
      (!isTurnEnd && !isRestored) ||
      change.workspace.sshHostId !== null ||
      !this.deps.isSwitchingEnabled()
    ) {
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
      this.pendingByPane.get(change.paneKey)?.stateStartedAt === row.stateStartedAt
    ) {
      return
    }
    let resolve!: (result: TerminalLimitSwitchOutcome) => void
    const promise = new Promise<TerminalLimitSwitchOutcome>((r) => {
      resolve = r
    })
    if (limit !== null) {
      this.pendingByPane.set(change.paneKey, { stateStartedAt: row.stateStartedAt, promise })
    }
    void this.handle(change.paneKey, row, adapter, limit, now)
      .catch((error: unknown) => {
        console.warn('[runtime] terminal usage-limit handling failed', {
          paneKey: change.paneKey,
          error
        })
        return UNMOVED
      })
      .then((result) => {
        if (limit !== null) {
          if (this.pendingByPane.get(change.paneKey)?.promise === promise) {
            this.pendingByPane.delete(change.paneKey)
          }
          setBounded(
            this.settledByPane,
            change.paneKey,
            { stateStartedAt: row.stateStartedAt, result },
            64
          )
        }
        resolve(result)
      })
  }

  awaitLimitSwitch(paneKey: string, stateStartedAt: number) {
    const pending = this.pendingByPane.get(paneKey)
    if (pending?.stateStartedAt === stateStartedAt) {
      return pending.promise
    }
    const settled = this.settledByPane.get(paneKey)
    return settled?.stateStartedAt === stateStartedAt ? Promise.resolve(settled.result) : null
  }

  classifyLimit(row: AgentStatusIpcPayload, now: number) {
    const adapter = row.agentType ? this.adapterForAgent(row.agentType) : undefined
    const limit = adapter?.terminal?.limit?.(row, now) ?? null
    return adapter && limit ? { provider: adapter.provider, label: adapter.label, limit } : null
  }

  private adapterForAgent(agentType: string): AutomaticSwitchAdapter | undefined {
    for (const adapter of this.deps.adapters().values()) {
      if (adapter.terminal?.agents.includes(agentType as TuiAgent)) {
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
    mover.watchMovedPty(pane.pty.ptyId)
    try {
      const moveIfSpent = async (
        continueAfterLimit: boolean
      ): Promise<TerminalLimitSwitchOutcome> =>
        mover.wasPtyMoved(pane.pty.ptyId) ||
        (terminal.hostAccount() !== account &&
          terminal.isAccountSpent?.(
            account,
            this.deps.readCooldowns(adapter.provider),
            this.deps.now()
          ) &&
          (await mover.movePane(adapter.provider, terminal, pane, { continueAfterLimit })))
          ? { outcome: 'moved' }
          : UNMOVED
      if (limit === null) {
        return moveIfSpent(false)
      }
      mover.noteLimitedPane(adapter.provider, paneKey)
      const inFlight = this.inFlightSwitchByProvider.get(adapter.provider)
      if (!inFlight && account !== terminal.hostAccount()) {
        return moveIfSpent(true)
      }
      const turnEndedAt = row.mainAgent?.stateStartedAt ?? row.stateStartedAt
      const after = adapter.after()
      if (
        !inFlight &&
        (!Number.isFinite(after) ||
          turnEndedAt <= after ||
          turnEndedAt > now ||
          cutCooldownResetAt({ resetsAt: limit.resetsAt, turnEndedAt }, now) <= now)
      ) {
        return UNMOVED
      }
      let result: AutomaticAccountSwitchResult | undefined
      if (inFlight) {
        // Single-flight per provider: concurrent limits share the active switch preflight.
        result = await inFlight
      }
      if (result === undefined && terminal.hostAccount() === account) {
        if (
          !Number.isFinite(after) ||
          turnEndedAt <= after ||
          turnEndedAt > now ||
          cutCooldownResetAt({ resetsAt: limit.resetsAt, turnEndedAt }, now) <= now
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
          const home = await terminal.hostLaunchHome?.()
          if (!home) {
            return undefined
          }
          return adapter.switch({
            provider: adapter.provider,
            hostId: LOCAL_EXECUTION_HOST_ID,
            cuts: [
              {
                id: `terminal:${paneKey}`,
                subject: {
                  kind: 'terminal',
                  paneKey,
                  ptyId: pane.pty.ptyId,
                  ...(pane.session?.transcriptPath && {
                    transcriptPath: pane.session.transcriptPath
                  }),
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
        })()
        this.inFlightSwitchByProvider.set(adapter.provider, switchPromise)
        try {
          result = await switchPromise
        } finally {
          if (this.inFlightSwitchByProvider.get(adapter.provider) === switchPromise) {
            this.inFlightSwitchByProvider.delete(adapter.provider)
          }
        }
      }
      if (result && !('reasons' in result)) {
        await mover.whenIdle(adapter.provider)
        return mover.wasPtyMoved(pane.pty.ptyId) ? { outcome: 'moved' } : UNMOVED
      }
      if (result && 'reasons' in result) {
        const reason = result.reasons[0]?.reason
        const reasonText = reason
          ? automaticAccountSwitchReasonText(reason, adapter.label)
          : undefined
        if (reasonText) {
          this.deps.emitPaneNotice(pane.pty.ptyId, reasonText)
        }
        return reasonText ? { outcome: 'unmoved', reasonText } : UNMOVED
      }
      await mover.whenIdle(adapter.provider)
      return moveIfSpent(true)
    } finally {
      mover.unnoteLimitedPane(adapter.provider, paneKey)
      mover.unwatchMovedPty(pane.pty.ptyId)
    }
  }
}
