import { handleTerminalLimit, noteChildWorkActive } from './terminal-usage-limit-attempt'
import { BoundedMap } from '#shared/collections/bounded-map'
import { agentPaneWorkspace } from '../../../agent-hooks/observations/agent-transition-detector'
import { pendingClaudeStop } from './claude-terminal-onward-gate'
import { isPersonTypedTerminalInput } from '#shared/terminal/input/terminal-untyped-input'
import { paneIdentityKey } from '#shared/workspace-layout/stable-pane-id'
import { isHostShuttingDown } from '../../../host/host-shutdown-state'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import type { AutomaticSwitchAdapter } from '../../../providers/accounts/automatic-switch-adapter'
import { AutomaticSwitchLimitReachedDeduper } from '../../../telemetry/automatic-account-switch-limit-telemetry'
import { trackAutomaticAccountSwitchContinued } from '../../../telemetry/automatic-account-switch-telemetry'
import {
  classifyTerminalAdapterLimit,
  limitedUnderCommands,
  noteDisabledOrRemoteTerminalLimit,
  noteLocalTerminalLimit,
  observeTerminalLimitGate,
  type TerminalLimitSwitchOutcome,
  type TerminalUsageLimitDeps
} from './terminal-usage-limit-detect'
import { takeTerminalOnward } from './terminal-usage-limit-onward'
import { UNMOVED, type InFlightTerminalSwitch } from './terminal-usage-limit-join'
import type { TerminalRunFactsRegister } from '../lifecycle/terminal-run-facts'
import * as outcomes from './terminal-outcome-tracking'

export type { TerminalLimitSwitchOutcome, TerminalUsageLimitDeps }

import { isAgentPaneIdlePhase } from '../../session-lifecycle/projection/automatic-pane-move'

/** Event-driven terminal usage-limit trigger and spent-account turn-end mover. */
export class TerminalUsageLimit {
  private readonly outcomeByPane = new Map<string, outcomes.TerminalOutcomeEntry>()
  private readonly settledOutcomeKeys = new Set<string>()
  private pendingOnwardByPane = new outcomes.PendingDeliveries()
  private readonly inFlightSwitchByProvider = new Map<
    AutomaticSwitchAdapter['provider'],
    InFlightTerminalSwitch
  >()
  private readonly childStops = new BoundedMap<string, number>({ maxEntries: 512 })
  private readonly limitReached = new AutomaticSwitchLimitReachedDeduper()
  private readonly startedAt: number
  private readonly generations = new Map<AutomaticSwitchAdapter['provider'], number>()
  constructor(
    private readonly deps: TerminalUsageLimitDeps & {
      runFacts?: Pick<TerminalRunFactsRegister, 'onInput'>
    }
  ) {
    this.startedAt = deps.now()
    deps.runFacts?.onInput((ptyId, _at, data) => {
      if (this.pendingOnwardByPane.size && isPersonTypedTerminalInput(data)) {
        for (const key of this.pendingOnwardByPane.keysFor(ptyId)) {
          if (!this.pendingOnwardByPane.get(key)?.accepted) {
            this.pendingOnwardByPane.delete(key)
          }
        }
      }
    })
  }

  clearPendingOnward(provider?: AutomaticSwitchAdapter['provider']): void {
    if (provider) {
      this.generations.set(provider, (this.generations.get(provider) ?? 0) + 1)
      for (const [key, pending] of this.pendingOnwardByPane) {
        if (pending.provider === provider) {
          this.pendingOnwardByPane.delete(key)
        }
      }
      for (const entry of this.outcomeByPane.values()) {
        if (entry.onward?.provider === provider) {
          entry.onward = undefined
        }
      }
      return
    }
    // Deliveries already in flight can only write to the discarded map.
    this.pendingOnwardByPane = new outcomes.PendingDeliveries()
  }

  notePtyExited(ptyId: string): void {
    if (!this.hasPendingClaude) {
      return
    }
    for (const key of this.pendingOnwardByPane.keysFor(ptyId)) {
      if (this.pendingOnwardByPane.claude.has(key)) {
        this.pendingOnwardByPane.delete(key)
      }
    }
  }

  get hasPendingClaude(): boolean {
    return this.pendingOnwardByPane.claude.size > 0
  }

  // A token-only stop after a foreign stop has no semantic row mutation.
  observeClaudeStop(name: string | undefined, row: AgentStatusIpcPayload): void {
    if (name !== 'Stop' && name !== 'StopFailure') {
      return
    }
    const { paneKey, receivedAt: at } = row
    const matched = pendingClaudeStop(this.pendingOnwardByPane, paneKey, row, this.deps)
    if (matched) {
      const workspace = agentPaneWorkspace(row.worktreeId ?? '', row.connectionId)
      this.observe(
        { kind: 'observed', phase: 'done', paneKey, workspace, at },
        row,
        undefined,
        matched
      )
    }
  }

  observe(
    change: AgentPaneChange,
    snapshot?: AgentStatusIpcPayload | null,
    retry?: outcomes.TerminalOutcomeEntry,
    matched?: ReturnType<typeof pendingClaudeStop>
  ): void {
    const pending = this.pendingOnwardByPane
    const claude = pending.claude.size ? pending : undefined
    outcomes.trackTerminalWorkingTurn(change, snapshot, this.outcomeByPane, claude, this.deps)
    const gate = observeTerminalLimitGate(change, isAgentPaneIdlePhase)
    const { isRestored } = gate
    const held = change.kind === 'observed' && change.heldFailure
    // A foreign stop can put the pane at idle before the opened turn's own end arrives.
    if (claude && !gate.isTurnEnd && change.kind === 'observed' && change.phase === 'done') {
      matched ??= pendingClaudeStop(claude, change.paneKey, snapshot, this.deps)
    }
    const isTurnEnd = gate.isTurnEnd || !!matched || !!held
    if (isRestored) {
      this.pendingOnwardByPane.delete(paneIdentityKey(change.paneKey))
    }
    if (!isTurnEnd && !isRestored) {
      return
    }
    const row = snapshot === undefined ? this.deps.readHookRow(change.paneKey) : snapshot
    if (row?.agentType === 'claude' && row.observation?.origin === 'launch') {
      return
    }
    const eligibleRow =
      row && !row.structuredHost && !row.providerSessionOnly && row.agentType ? row : null
    const switchingEnabled =
      !!eligibleRow?.agentType && this.deps.isSwitchingEnabled(eligibleRow.agentType)
    // A delayed warm callback replays the held event after the command may have ended.
    const stillHeld = held && !(retry && eligibleRow?.state === 'done')
    if (stillHeld && !limitedUnderCommands(eligibleRow, change.at)) {
      noteChildWorkActive(this.childStops, this.startedAt, change, eligibleRow, switchingEnabled)
      return
    }
    const entry = this.outcomeByPane.get(change.paneKey)
    if (
      entry?.onward &&
      entry.unhydrated &&
      eligibleRow &&
      entry.turnEndedAt === outcomes.terminalRowTurnEndedAt(eligibleRow)
    ) {
      retry ??= entry
    }
    if (
      retry &&
      !outcomes.canRetryTerminalWarm(
        entry,
        retry,
        eligibleRow,
        stillHeld || isAgentPaneIdlePhase(this.deps.phaseOf(change.paneKey))
      )
    ) {
      return
    }
    const now = this.deps.now()
    const isRemote = Boolean(change.workspace?.sshHostId)
    if (!switchingEnabled || isRemote) {
      noteDisabledOrRemoteTerminalLimit(
        this.limitReached,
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
        ? takeTerminalOnward(pending, change.paneKey, eligibleRow, adapter, limit, matched)
        : null
    if (onward && 'refused' in onward) {
      trackAutomaticAccountSwitchContinued({
        provider: 'claude',
        surface: 'terminal',
        hop: onward.hop,
        result: 'failed_other',
        reason: onward.refused
      })
      return
    }
    if (!onward || outcomes.isManagedQuota(onward)) {
      noteLocalTerminalLimit(
        this.limitReached,
        eligibleRow,
        adapter,
        limit,
        this.startedAt,
        isTurnEnd,
        () =>
          !!onward &&
          onward.originalCut.refused?.[0]?.id !== onward.accountId &&
          adapter?.standing?.(onward.originalCut.refused, now).has(onward.accountId)
      )
    }
    if (eligibleRow && adapter?.terminal && (onward || limit)) {
      const failure = limit ?? {}
      const warmRetry = retry
        ? undefined
        : (entry: outcomes.TerminalOutcomeEntry) => this.observe(change, undefined, entry)
      outcomes.trackTerminalOutcome(
        this.outcomeByPane,
        this.settledOutcomeKeys,
        change.paneKey,
        eligibleRow,
        async (next) => {
          if (isHostShuttingDown()) {
            return UNMOVED
          }
          if (!isRestored && eligibleRow.mainAgent?.outcome === 'failure') {
            next.liveFailureAt = eligibleRow.turnEndedAt ?? eligibleRow.mainAgent.stateStartedAt
          }
          next.dispatchId =
            entry?.unhydrated &&
            entry.turnEndedAt === next.turnEndedAt &&
            entry.dispatchId !== undefined
              ? entry.dispatchId
              : this.deps.paneMover().paneRestartDispatchId?.(change.paneKey)
          const generation = this.generations.get(adapter.provider)
          const deliveries = this.pendingOnwardByPane
          const current = () =>
            this.outcomeByPane.get(change.paneKey) === next &&
            !next.superseded &&
            deliveries === this.pendingOnwardByPane &&
            this.generations.get(adapter.provider) === generation
          const outcome = await handleTerminalLimit(
            {
              deps: this.deps,
              inFlightMap: this.inFlightSwitchByProvider,
              pendingOnwardByPane: deliveries,
              limitReached: this.limitReached,
              current
            },
            eligibleRow,
            adapter,
            failure,
            onward,
            isRestored,
            next,
            warmRetry
          )
          if ('lost' in outcome && outcome.lost) {
            delete outcome.lost
            const latest = this.deps.readHookRow(change.paneKey)
            const worktreeId = eligibleRow.worktreeId ?? change.workspace?.worktreeId
            if (
              next.liveFailureAt !== undefined &&
              current() &&
              this.deps.isSwitchingEnabled(adapter.provider) &&
              !isHostShuttingDown() &&
              !next.dispatchId &&
              !(worktreeId && this.deps.isWorkspaceAsleep?.(worktreeId)) &&
              (!latest ||
                latest.sessionBoundary === true ||
                (latest.state === 'done' &&
                  outcomes.terminalRowTurnEndedAt(latest) <= next.turnEndedAt))
            ) {
              const failed =
                eligibleRow.state === 'working'
                  ? { ...eligibleRow, state: 'done' as const, stateStartedAt: next.turnEndedAt }
                  : eligibleRow
              this.deps.tellMoveFailed?.(this.withLimitSwitch(failed))
            }
          }
          return outcome
        },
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

  withLimitSwitch<T extends Pick<AgentStatusIpcPayload, 'paneKey' | 'turnEndedAt' | 'mainAgent'>>(
    row: T
  ): T {
    if (row.mainAgent?.outcome !== 'failure') {
      return row
    }
    const entry = this.outcomeByPane.get(row.paneKey)
    return entry?.liveFailureAt === (row.turnEndedAt ?? row.mainAgent.stateStartedAt) &&
      !entry.superseded
      ? { ...row, mainAgent: { ...row.mainAgent, limitSwitchRegistered: true } }
      : row
  }

  awaitLimitSwitch(
    paneKey: string,
    stateStartedAt: number
  ): Promise<TerminalLimitSwitchOutcome> | null {
    return outcomes.awaitTerminalOutcome(this.outcomeByPane.get(paneKey), stateStartedAt)
  }

  classifyLimit(row: AgentStatusIpcPayload, now: number) {
    return classifyTerminalAdapterLimit(
      row.agentType ? this.adapterForAgent(row.agentType) : undefined,
      row,
      now
    )
  }

  private adapterForAgent(agentType: string): AutomaticSwitchAdapter | undefined {
    return [...this.deps.adapters().values()].find((a) =>
      a.terminal?.agents.some((agent) => agent === agentType)
    )
  }
}
