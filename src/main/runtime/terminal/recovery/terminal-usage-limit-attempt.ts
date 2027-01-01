import type { BoundedMap } from '#shared/collections/bounded-map'
import { paneIdentityKey } from '#shared/workspace-layout/stable-pane-id'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import { trackAutomaticAccountSwitchAttempt } from '../../../telemetry/automatic-account-switch-telemetry'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalLimit,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import type { AutomaticSwitchLimitReachedDeduper } from '../../../telemetry/automatic-account-switch-limit-telemetry'
import {
  detectClaudeTerminalUsageLimit,
  limitedUnderCommands,
  terminalLimitKey,
  isTerminalPaneCurrent,
  type TerminalLimitSwitchOutcome,
  type TerminalUsageLimitDeps
} from './terminal-usage-limit-detect'
import { resolveTerminalOnwardAccount } from './terminal-usage-limit-onward'
import {
  continueLimitedTerminal,
  UNMOVED,
  type InFlightTerminalSwitch
} from './terminal-usage-limit-join'
import * as outcomes from './terminal-outcome-tracking'
import { terminalPaneStaysOutcome } from './terminal-usage-limit-stays'
import {
  isAgentPaneIdlePhase,
  TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS as WAIT
} from '../../session-lifecycle/projection/automatic-pane-move'

function sameLaunch(initial: AutomaticSwitchTerminalPane, pane: AutomaticSwitchTerminalPane) {
  return (
    initial.pty.ptyId === pane.pty.ptyId &&
    initial.pty.incarnationId === pane.pty.incarnationId &&
    initial.session?.id === pane.session?.id
  )
}

export async function handleTerminalLimit(
  {
    deps,
    inFlightMap,
    pendingOnwardByPane,
    limitReached,
    current
  }: {
    deps: TerminalUsageLimitDeps
    inFlightMap: Map<AutomaticSwitchAdapter['provider'], InFlightTerminalSwitch>
    pendingOnwardByPane: outcomes.PendingDeliveries
    limitReached: AutomaticSwitchLimitReachedDeduper
    current: () => boolean
  },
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
  const now = deps.now()
  const deadline = now + (deps.attemptTimeoutMs ?? WAIT)
  const limitedPty = terminal.paneForKey?.(paneKey)?.pty
  const capture = deps.paneMover().capturePaneRestartWorker
  const initial = capture && terminal.paneForKey?.(paneKey)
  const worker = initial ? capture(initial) : undefined
  const resolved = await outcomes.findTerminalLimitPane(
    terminal,
    paneKey,
    isRestored,
    deadline,
    deps.now
  )
  if (!current() || !deps.isSwitchingEnabled(adapter.provider)) {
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
  if (initial && !sameLaunch(initial, pane)) {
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
  // A pane restarted during the wait is not the one that reached the limit, so its account isn't spent.
  const samePane =
    !entry.superseded &&
    deps.readHookRow(paneKey)?.stateStartedAt === entry.stateStartedAt &&
    (!limitedPty ||
      (limitedPty.ptyId === pane.pty.ptyId && limitedPty.incarnationId === pane.pty.incarnationId))
  const spent = samePane ? { account, turnEndedAt: entry.turnEndedAt, now } : undefined
  const spentLimit = pending && !pending.cause ? null : limit
  const stays = terminalPaneStaysOutcome(adapter, row, pane, spentLimit, isRestored, spent)
  if (stays) {
    return stays
  }
  entry.resolvedAccount = true
  const agy = adapter.provider === 'antigravity'
  const commandsRunning = row.state === 'working'
  const atRest = (phase = deps.phaseOf(paneKey)) => {
    if (!commandsRunning) {
      return isAgentPaneIdlePhase(phase)
    }
    const live = deps.readHookRow(paneKey)
    return (
      !!live &&
      outcomes.terminalRowTurnEndedAt(live) === entry.turnEndedAt &&
      (isAgentPaneIdlePhase(phase)
        ? live.state === 'done'
        : phase === 'working' && limitedUnderCommands(live, deps.now()))
    )
  }
  const samePaneAndTurn = () =>
    current() && isTerminalPaneCurrent(deps, atRest, terminal, pane, entry.stateStartedAt)
  const isCurrent = () => deps.now() < deadline && samePaneAndTurn()
  const captured = worker ?? capture?.(pane)
  const result = await continueLimitedTerminal({
    dispatchId: entry.dispatchId === undefined ? captured?.dispatchId : entry.dispatchId,
    worker: captured,
    reportAttempt: (props) =>
      limitReached.terminalAttempt(terminalLimitKey(row, entry.turnEndedAt), props),
    inFlightMap,
    pendingOnwardByPane,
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
    deps,
    now,
    deadline,
    atRest,
    isCurrent,
    canContinue: current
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

export function noteChildWorkActive(
  childStops: BoundedMap<string, number>,
  startedAt: number,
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
    row.mainAgent.stateStartedAt >= startedAt &&
    childStops.get(session) !== row.mainAgent.stateStartedAt &&
    detectClaudeTerminalUsageLimit(row, change.at)
  ) {
    childStops.set(session, row.mainAgent.stateStartedAt)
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
