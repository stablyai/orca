import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalLimit,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import type { AutomaticSwitchLimitReachedDeduper } from '../../../telemetry/automatic-account-switch-limit-telemetry'
import {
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
    current() &&
    deps.now() < deadline &&
    isTerminalPaneCurrent(deps, isAgentPaneIdlePhase, terminal, pane, entry.stateStartedAt)
  const captured = worker ?? capture?.(pane)
  return continueLimitedTerminal({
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
    isCurrent,
    canContinue: current
  })
}
