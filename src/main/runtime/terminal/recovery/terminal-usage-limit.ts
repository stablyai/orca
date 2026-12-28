import { formatUsageLimitResetClock } from '#shared/agent-session/failures/agent-session-usage-limit'
import { translateAutomaticSwitchText as translate } from '../../../providers/accounts/automatic-switch-reason'
import type { TerminalSwitchFailure } from '#shared/remote-runtime/session-graph/runtime-client-events'
import { BoundedMap } from '#shared/collections/bounded-map'
import { agentPaneWorkspace } from '../../../agent-hooks/observations/agent-transition-detector'
import { pendingClaudeStop } from './claude-terminal-onward-gate'
import { isPersonTypedTerminalInput } from '#shared/terminal/input/terminal-untyped-input'
import { paneIdentityKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { isHostShuttingDown, onHostShutdown } from '../../../host/host-shutdown-state'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalLimit
} from '../../../providers/accounts/automatic-switch-adapter'
import { AutomaticSwitchLimitReachedDeduper } from '../../../telemetry/automatic-account-switch-limit-telemetry'
import {
  trackAutomaticAccountSwitchAttempt,
  trackAutomaticAccountSwitchContinued
} from '../../../telemetry/automatic-account-switch-telemetry'
import {
  classifyTerminalAdapterLimit,
  detectClaudeTerminalUsageLimit,
  limitedUnderCommands,
  noteDisabledOrRemoteTerminalLimit,
  noteLocalTerminalLimit,
  terminalLimitKey,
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
  private pendingOnwardByPane = new outcomes.PendingDeliveries()
  private readonly inFlightSwitchByProvider = new Map<
    AutomaticSwitchAdapter['provider'],
    InFlightTerminalSwitch
  >()
  private readonly childStops = new BoundedMap<string, number>({ maxEntries: 512 })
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
        for (const key of this.pendingOnwardByPane.keysFor(ptyId)) {
          if (!this.pendingOnwardByPane.get(key)?.accepted) {
            this.pendingOnwardByPane.delete(key)
          }
        }
      }
    })
  }

  releaseAlert?: (failure: TerminalSwitchFailure) => void

  alertStamp = (
    row: Pick<AgentStatusIpcPayload, 'paneKey' | 'turnEndedAt' | 'mainAgent'>,
    lead = row.mainAgent
  ) => {
    const at = lead?.outcome === 'failure' ? (row.turnEndedAt ?? lead.stateStartedAt) : undefined
    return at !== undefined && this.outcomeByPane.get(row.paneKey)?.alertAt === at ? at : undefined
  }

  private holdAlert(
    row: AgentStatusIpcPayload,
    worktreeId: string,
    entry: outcomes.TerminalOutcomeEntry,
    agent: string,
    resetsAt?: number
  ) {
    const { paneKey, tabId, agentType, stateStartedAt, receivedAt, turnCompletedAt } = row
    const turnEndedAt = turnCompletedAt ?? row.turnEndedAt ?? entry.turnEndedAt
    const original = { paneKey, tabId, agentType, stateStartedAt, receivedAt, turnEndedAt }
    const working = row.state === 'working'
    entry.alertAt = row.turnEndedAt ?? entry.turnEndedAt
    const release = () => entry.finishAlert?.()
    const remaining = Math.min(WAIT, entry.alertAt + WAIT - this.deps.now())
    const timer = setTimeout(release, Math.max(0, remaining))
    const off = onHostShutdown(release)
    entry.cancelAlert = () => {
      clearTimeout(timer)
      off()
      entry.finishAlert = undefined
    }
    entry.finishAlert = (result) => {
      const reasonText = result?.outcome === 'unmoved' ? result.reasonText : undefined
      if (working && result && !entry.resolvedAccount && !reasonText && !entry.alertReason) {
        return
      }
      entry.cancelAlert?.()
      if (entry.superseded || (result && outcomes.isLimitSwitchContinued(result))) {
        return
      }
      const current = this.deps.readHookRow(paneKey)
      const stayed = current && current.observation?.origin !== 'launch'
      if (stayed && this.alertStamp(current) == null) {
        return
      }
      entry.alertAt = undefined
      entry.releasedAt = turnEndedAt
      const words = 'components.native-chat.failureWords.'
      const fallback = () =>
        translate(`${words}usageLimitReached`, '{{agent}} hit its usage limit.', { agent })
      let reason = entry.alertReason || reasonText || fallback()
      if (resetsAt && stayed && result?.outcome !== 'moved') {
        const when = formatUsageLimitResetClock(resetsAt, this.deps.now())
        reason += ` ${translate(`${words}usageLimitResetsAt`, 'It resets at {{when}}.', { when })}`
      }
      this.releaseAlert?.({ ...original, worktreeId, reason })
    }
  }

  clearPendingOnward(): void {
    for (const entry of this.outcomeByPane.values()) {
      entry.finishAlert?.()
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
    const switchingEnabled = this.deps.isSwitchingEnabled()
    const disabled = !switchingEnabled && this.sawEnabled
    this.sawEnabled = switchingEnabled
    if (disabled) {
      this.clearPendingOnward()
      this.deps.paneMover()?.clearHolderSnapshots()
    }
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
    // A delayed warm callback replays the held event after the command may have ended.
    const stillHeld = held && !(retry && eligibleRow?.state === 'done')
    if (stillHeld && !limitedUnderCommands(eligibleRow, change.at)) {
      this.noteChildWorkActive(change, eligibleRow, switchingEnabled)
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
          const live = !isRestored && this.releaseAlert && change.workspace
          const end = eligibleRow.turnCompletedAt ?? eligibleRow.turnEndedAt ?? next.turnEndedAt
          if (entry?.releasedAt === end) {
            next.releasedAt = end
          } else if (live && eligibleRow.mainAgent?.outcome === 'failure') {
            this.holdAlert(eligibleRow, live.worktreeId, next, adapter.label, limit?.resetsAt)
          }
          next.dispatchId =
            entry?.unhydrated &&
            entry.turnEndedAt === next.turnEndedAt &&
            entry.dispatchId !== undefined
              ? entry.dispatchId
              : this.deps.paneMover().paneRestartDispatchId?.(change.paneKey)
          return this.handle(eligibleRow, adapter, failure, onward, isRestored, next, warmRetry)
        },
        true
      )
    }
  }

  private noteChildWorkActive(
    change: AgentPaneChange,
    row: AgentStatusIpcPayload | null,
    switchingEnabled: boolean
  ): void {
    const session = row?.providerSession?.id ?? row?.launchToken ?? paneIdentityKey(change.paneKey)
    if (
      switchingEnabled &&
      change.workspace &&
      !change.workspace.sshHostId &&
      row?.agentType === 'claude' &&
      row.state === 'working' &&
      row.mainAgent?.state === 'done' &&
      !row.claudeTaskWakeupPending &&
      row.mainAgent.stateStartedAt >= this.startedAt &&
      this.childStops.get(session) !== row.mainAgent.stateStartedAt &&
      detectClaudeTerminalUsageLimit(row, change.at)
    ) {
      this.childStops.set(session, row.mainAgent.stateStartedAt)
      trackAutomaticAccountSwitchAttempt({
        provider: 'claude',
        surface: 'terminal',
        runtime: 'local',
        outcome: 'skipped',
        skip_reason: 'child_work_active',
        hop: 0,
        onward: false
      })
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
    const commandsRunning = row.state === 'working'
    const atRest = (phase = this.deps.phaseOf(paneKey)) => {
      if (!commandsRunning) {
        return isAgentPaneIdlePhase(phase)
      }
      const current = this.deps.readHookRow(paneKey)
      return (
        !!current &&
        outcomes.terminalRowTurnEndedAt(current) === entry.turnEndedAt &&
        (isAgentPaneIdlePhase(phase)
          ? current.state === 'done'
          : phase === 'working' && limitedUnderCommands(current, this.deps.now()))
      )
    }
    const samePaneAndTurn = () =>
      this.outcomeByPane.get(paneKey) === entry &&
      !entry.superseded &&
      isTerminalPaneCurrent(this.deps, atRest, terminal, pane, entry.stateStartedAt)
    const isCurrent = () => this.deps.now() < deadline && samePaneAndTurn()
    const captured = worker ?? capture?.(pane)
    const result = await continueLimitedTerminal({
      dispatchId: entry.dispatchId === undefined ? captured?.dispatchId : entry.dispatchId,
      worker: captured,
      reportAttempt: (props) =>
        this.limitReached.terminalAttempt(terminalLimitKey(row, entry.turnEndedAt), props),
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
      atRest,
      isCurrent,
      alert: entry,
      canContinue: () => this.outcomeByPane.get(paneKey) === entry && !entry.superseded
    })
    // A pre-stop refusal still gets the ordinary attempt when the last command exits.
    if (
      commandsRunning &&
      result.outcome === 'unmoved' &&
      !captured?.stopStarted &&
      samePaneAndTurn()
    ) {
      entry.resolvedAccount = undefined
    }
    return result
  }
}
