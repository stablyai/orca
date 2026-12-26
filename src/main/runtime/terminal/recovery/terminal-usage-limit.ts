import { isPersonTypedTerminalInput } from '#shared/terminal/input/terminal-untyped-input'
import { paneIdentityKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { isHostShuttingDown, isHostStoppingOrShuttingDown } from '../../../host/host-shutdown-state'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalLimit
} from '../../../providers/accounts/automatic-switch-adapter'
import { AutomaticSwitchLimitReachedDeduper } from '../../../telemetry/automatic-account-switch-limit-telemetry'
import {
  classifyTerminalAdapterLimit,
  noteDisabledOrRemoteTerminalLimit,
  noteLocalTerminalLimit,
  observeTerminalLimitGate,
  isTerminalPaneCurrent,
  type TerminalLimitSwitchOutcome,
  type TerminalUsageLimitDeps
} from './terminal-usage-limit-detect'
import { resolveTerminalOnwardAccount, takeTerminalOnward } from './terminal-usage-limit-onward'
import {
  continueLimitedTerminal,
  UNMOVED,
  type InFlightTerminalSwitch
} from './terminal-usage-limit-join'
import type { TerminalRunFactsRegister } from '../lifecycle/terminal-run-facts'
import * as outcomes from './terminal-outcome-tracking'

export type { TerminalLimitSwitchOutcome, TerminalUsageLimitDeps }

import {
  isAgentPaneIdlePhase,
  TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS as WAIT
} from '../../session-lifecycle/projection/automatic-pane-move'

/** Event-driven terminal usage-limit trigger and spent-account turn-end mover. */
export class TerminalUsageLimit {
  private readonly outcomeByPane = new Map<string, outcomes.TerminalOutcomeEntry>()
  private readonly settledOutcomeKeys = new Set<string>()
  private readonly pendingOnwardByPane = new Map<string, outcomes.PendingTerminalOnward>()
  private readonly inFlightSwitchByProvider = new Map<
    AutomaticSwitchAdapter['provider'],
    InFlightTerminalSwitch
  >()
  private readonly limitReached = new AutomaticSwitchLimitReachedDeduper()
  private readonly startedAt: number
  private sawEnabled = false
  constructor(
    private readonly deps: TerminalUsageLimitDeps & {
      runFacts?: Pick<TerminalRunFactsRegister, 'onInput'>
    }
  ) {
    this.startedAt = deps.now()
    deps.runFacts?.onInput((ptyId, _at, data) => {
      if (this.pendingOnwardByPane.size && isPersonTypedTerminalInput(data)) {
        for (const [key, pending] of this.pendingOnwardByPane) {
          if (pending.ptyId === ptyId && !pending.accepted) {
            this.pendingOnwardByPane.delete(key)
          }
        }
      }
    })
  }

  observe(change: AgentPaneChange, retry?: outcomes.TerminalOutcomeEntry): void {
    const beganWorking =
      (change.kind === 'moved' && change.to === 'working') ||
      (change.kind === 'seeded' && change.fromTitle && change.phase === 'working')
    const previousStop = beganWorking ? this.outcomeByPane.get(change.paneKey) : undefined
    if (previousStop) {
      const row = this.deps.readHookRow(change.paneKey)
      if (
        !row ||
        (!previousStop.resolvedAccount &&
          outcomes.terminalRowTurnEndedAt(row) !== previousStop.turnEndedAt)
      ) {
        previousStop.superseded = true
        previousStop.unhydrated = undefined
      }
    }
    const { isTurnEnd, isRestored } = observeTerminalLimitGate(change, isAgentPaneIdlePhase)
    const switchingEnabled = this.deps.isSwitchingEnabled()
    const disabled = !switchingEnabled && this.sawEnabled
    this.sawEnabled = switchingEnabled
    if (disabled) {
      this.pendingOnwardByPane.clear()
      this.deps.paneMover()?.clearHolderSnapshots()
    }
    if (isRestored) {
      this.pendingOnwardByPane.delete(paneIdentityKey(change.paneKey))
    }
    if (!isTurnEnd && !isRestored) {
      return
    }
    const row = this.deps.readHookRow(change.paneKey)
    const eligibleRow =
      row && !row.structuredHost && !row.providerSessionOnly && row.agentType ? row : null
    const entry = this.outcomeByPane.get(change.paneKey)
    if (entry?.onward && entry.unhydrated && entry.stateStartedAt === eligibleRow?.stateStartedAt) {
      retry ??= entry
    }
    if (
      retry &&
      !outcomes.canRetryTerminalWarm(entry, retry, eligibleRow, this.deps.phaseOf(change.paneKey))
    ) {
      return
    }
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
        ? takeTerminalOnward(this.pendingOnwardByPane, change.paneKey, eligibleRow, adapter, limit)
        : null
    if (!onward || outcomes.isManagedQuota(onward)) {
      noteLocalTerminalLimit(
        this.limitReached,
        change.paneKey,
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
        : (entry: outcomes.TerminalOutcomeEntry) => this.observe(change, entry)
      outcomes.trackTerminalOutcome(
        this.outcomeByPane,
        this.settledOutcomeKeys,
        change.paneKey,
        eligibleRow,
        async (next) => {
          if (isHostShuttingDown()) {
            return UNMOVED
          }
          next.dispatchId =
            entry?.unhydrated &&
            entry.stateStartedAt === next.stateStartedAt &&
            entry.dispatchId !== undefined
              ? entry.dispatchId
              : this.deps.paneMover().paneRestartDispatchId?.(change.paneKey)
          return this.handle(eligibleRow, adapter, failure, onward, isRestored, next, warmRetry)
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

  private async handle(
    row: AgentStatusIpcPayload,
    adapter: AutomaticSwitchAdapter,
    limit: AutomaticSwitchTerminalLimit,
    pending: outcomes.ActiveTerminalOnward | null,
    isRestored: boolean,
    entry: outcomes.TerminalOutcomeEntry,
    retryWarm?: (entry: outcomes.TerminalOutcomeEntry) => void
  ): Promise<TerminalLimitSwitchOutcome> {
    const { paneKey } = row
    const terminal = adapter.terminal!
    const now = this.deps.now()
    const deadline = now + (this.deps.attemptTimeoutMs ?? WAIT)
    const capture = this.deps.paneMover().capturePaneRestartWorker
    const initial = capture && terminal.paneForKey?.(paneKey)
    const worker = initial ? capture(initial) : undefined
    const resolved = await outcomes.findTerminalLimitPane(
      terminal,
      paneKey,
      isRestored,
      deadline,
      this.deps.now
    )
    if (entry.superseded) {
      return UNMOVED
    }
    const pane = resolved.timedOut ? null : resolved.pane
    const account = pane ? terminal.paneAccount(pane) : undefined
    if (!pane || account === undefined) {
      entry.unhydrated =
        isRestored || resolved.timedOut || !resolved.warmReady || !pane ? true : undefined
      entry.onward = entry.unhydrated ? pending : undefined
      if (resolved.timedOut && retryWarm) {
        void resolved.warm?.then((ready) => ready && retryWarm(entry)).catch(() => undefined)
      }
      return UNMOVED
    }
    if (
      initial &&
      (initial.pty.ptyId !== pane.pty.ptyId ||
        initial.pty.incarnationId !== pane.pty.incarnationId ||
        initial.session?.id !== pane.session?.id)
    ) {
      return UNMOVED
    }
    const matched = resolveTerminalOnwardAccount(pending ?? undefined, adapter, pane, account)
    if (pending && matched === undefined) {
      return UNMOVED
    }
    let onward = matched ? pending : null
    if (onward && outcomes.isManagedQuota(onward)) {
      limit = { ...limit, refused: onward.originalCut.refused }
      onward = null
    }
    const agy = adapter.provider === 'antigravity'
    const session = pane.session?.id
    if (
      (agy && !session) ||
      ((agy || isRestored) && session && row.providerSession && row.providerSession.id !== session)
    ) {
      return UNMOVED
    }
    entry.resolvedAccount = true
    const isCurrent = () =>
      !entry.superseded &&
      this.deps.now() < deadline &&
      isTerminalPaneCurrent(this.deps, isAgentPaneIdlePhase, terminal, pane, entry.stateStartedAt)
    const captured = worker ?? capture?.(pane)
    return continueLimitedTerminal({
      dispatchId: entry.dispatchId === undefined ? captured?.dispatchId : entry.dispatchId,
      worker: captured,
      inFlightMap: this.inFlightSwitchByProvider,
      pendingOnwardByPane: this.pendingOnwardByPane,
      row,
      paneKey,
      pane,
      adapter,
      terminal,
      agy,
      limit,
      account,
      onward,
      onwardAccount: onward?.accountId,
      turnEndedAt: entry.turnEndedAt,
      deps: this.deps,
      now,
      deadline,
      isCurrent,
      retryAfterMoves: (drained) => {
        void drained
          .then((running) => {
            if (
              !running ||
              isHostStoppingOrShuttingDown() ||
              !this.deps.isSwitchingEnabled() ||
              this.outcomeByPane.get(paneKey) !== entry ||
              entry.superseded ||
              !isTerminalPaneCurrent(
                this.deps,
                isAgentPaneIdlePhase,
                terminal,
                pane,
                entry.stateStartedAt
              )
            ) {
              return
            }
            entry.unhydrated = true
            entry.onward = pending
            this.observe(
              outcomes.seededLocalPaneChange(paneKey, this.deps.phaseOf(paneKey), this.deps.now()),
              entry
            )
          })
          .catch((error) => console.warn('[runtime] terminal limit retry failed', error))
      },
      canContinue: () => this.outcomeByPane.get(paneKey) === entry && !entry.superseded
    })
  }
}
