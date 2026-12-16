import type {
  AutomaticSwitchAdapter,
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import { awaitWithinDeadline } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  isTerminalPaneAccountsWarm,
  warmTerminalPaneAccounts
} from '../identity/terminal-pane-account-registry'
import { isAgentPaneIdlePhase } from '../../session-lifecycle/projection/automatic-pane-move'
import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { scopeProvider } from './terminal-limit-eligibility'
import {
  isTerminalPaneCurrent,
  type TerminalLimitSwitchOutcome,
  type TerminalUsageLimitDeps
} from './terminal-usage-limit-detect'
import type { ActiveTerminalOnward } from './terminal-usage-limit-onward'

import type { TerminalWaitingQueue, WaitingStop } from './terminal-waiting-queue'

export type TerminalOutcomeEntry = {
  waiting?: WaitingStop
  onward?: ActiveTerminalOnward | null
  stateStartedAt: number
  turnEndedAt: number
  promise: Promise<TerminalLimitSwitchOutcome>
  superseded?: true
  unhydrated?: true
  resolvedAccount?: true
}

type OutcomeByPane = Map<string, TerminalOutcomeEntry>

export const terminalRowTurnEndedAt = (row: {
  stateStartedAt: number
  mainAgent?: { stateStartedAt?: number }
}): number => row.mainAgent?.stateStartedAt ?? row.stateStartedAt

export const isTerminalOutcomeHandled = (
  entry: TerminalOutcomeEntry | undefined,
  row: { stateStartedAt: number; mainAgent?: { stateStartedAt?: number } } | null
): boolean => {
  if (!entry || !row || entry.unhydrated) {
    return false
  }
  const same =
    entry.stateStartedAt === row.stateStartedAt ||
    (entry.resolvedAccount === true && entry.turnEndedAt === terminalRowTurnEndedAt(row))
  if (same && entry.stateStartedAt !== row.stateStartedAt) {
    entry.stateStartedAt = row.stateStartedAt
  }
  return same
}

export const canRetryTerminalWarm = (
  current: TerminalOutcomeEntry | undefined,
  retry: TerminalOutcomeEntry,
  row: { stateStartedAt: number } | null,
  phase: AgentPhase
): boolean =>
  current === retry &&
  retry.unhydrated === true &&
  !retry.superseded &&
  row?.stateStartedAt === retry.stateStartedAt &&
  (phase === 'rest' || phase === 'done')

export function retryAfterTerminalWarm(
  warm: Promise<boolean> | undefined,
  retry: (() => void) | undefined
): void {
  void warm?.then((ready) => ready === true && retry?.()).catch(() => undefined)
}

export function matchesTerminalStop(
  stop: WaitingStop,
  row: AgentStatusIpcPayload | null
): row is AgentStatusIpcPayload {
  return (
    !!row &&
    !row.structuredHost &&
    !row.providerSessionOnly &&
    row.agentType === stop.row.agentType &&
    row.providerSession?.id === stop.row.providerSession?.id &&
    terminalRowTurnEndedAt(row) === stop.entry.turnEndedAt
  )
}

export function syncTerminalStopObservation(
  stop: WaitingStop,
  deps: TerminalUsageLimitDeps,
  phase: AgentPhase
): boolean {
  const row = deps.readHookRow(stop.row.paneKey)
  const terminal = deps.adapters().get(scopeProvider(stop.scope))?.terminal
  const { pane, entry } = stop
  if (
    !isAgentPaneIdlePhase(phase) ||
    !matchesTerminalStop(stop, row) ||
    !terminal?.resumes ||
    !pane ||
    !isTerminalPaneCurrent(deps, terminal, pane, row.stateStartedAt, true)
  ) {
    return false
  }
  entry.stateStartedAt = Math.max(entry.stateStartedAt, row.stateStartedAt)
  return true
}

export function bindTerminalAttemptPane(
  queue: TerminalWaitingQueue,
  stop: WaitingStop | undefined,
  pane: AutomaticSwitchTerminalPane,
  isCurrent: (pane: AutomaticSwitchTerminalPane) => boolean
): boolean {
  if (!stop) {
    return true
  }
  if (
    stop.pane &&
    (stop.pane.pty.ptyId !== pane.pty.ptyId ||
      stop.pane.pty.incarnationId !== pane.pty.incarnationId ||
      stop.pane.session?.id !== pane.session?.id ||
      !isCurrent(stop.pane))
  ) {
    queue.remove(stop)
    return false
  }
  queue.bindPane(stop, pane)
  return true
}

export function matchesTerminalLimitSession(
  adapter: AutomaticSwitchAdapter,
  pane: AutomaticSwitchTerminalPane,
  row: { providerSession?: { id: string } | null }
): boolean {
  return (
    adapter.provider !== 'antigravity' ||
    (!!pane.session && (!row.providerSession || row.providerSession.id === pane.session.id))
  )
}

export function trackTerminalSwitchPreference(
  deps: Pick<TerminalUsageLimitDeps, 'isSwitchingEnabled' | 'paneMover'>,
  invalidate: () => void
): () => boolean {
  let wasEnabled = false
  return () => {
    const enabled = deps.isSwitchingEnabled()
    if (wasEnabled && !enabled) {
      invalidate()
      deps.paneMover()?.clearHolderSnapshots()
    }
    wasEnabled = enabled
    return enabled
  }
}

export const seededLocalPaneChange = (paneKey: string, phase: AgentPhase, at: number) => ({
  kind: 'seeded' as const,
  paneKey,
  workspace: { worktreeId: '', sshHostId: null },
  phase,
  at
})

export function awaitTerminalOutcome(
  entry: TerminalOutcomeEntry | undefined,
  stateStartedAt: number
): Promise<TerminalLimitSwitchOutcome> | null {
  return entry && (entry.stateStartedAt === stateStartedAt || entry.turnEndedAt === stateStartedAt)
    ? entry.promise.then((outcome) => (entry.superseded ? { outcome: 'superseded' } : outcome))
    : null
}

export function settleTerminalOutcomeKey(
  outcomeByPane: OutcomeByPane,
  settledOutcomeKeys: Set<string>,
  paneKey: string,
  promise: Promise<TerminalLimitSwitchOutcome>
): void {
  const entry = outcomeByPane.get(paneKey)
  if (!entry || entry.waiting || entry.promise !== promise) {
    return
  }
  settledOutcomeKeys.delete(paneKey)
  settledOutcomeKeys.add(paneKey)
  if (settledOutcomeKeys.size > 64) {
    const oldest = settledOutcomeKeys.values().next().value!
    settledOutcomeKeys.delete(oldest)
    outcomeByPane.delete(oldest)
  }
}

// Registered outcomes make worker turn-stop reports wait for the switch.
export function trackTerminalOutcome(
  outcomeByPane: OutcomeByPane,
  settledOutcomeKeys: Set<string>,
  paneKey: string,
  row: { stateStartedAt: number; mainAgent?: { stateStartedAt?: number } },
  run: (entry: TerminalOutcomeEntry) => Promise<TerminalLimitSwitchOutcome>,
  register: boolean
): void {
  let bind!: (p: Promise<TerminalLimitSwitchOutcome>) => void
  const entry: TerminalOutcomeEntry = {
    stateStartedAt: row.stateStartedAt,
    turnEndedAt: terminalRowTurnEndedAt(row),
    promise: new Promise<TerminalLimitSwitchOutcome>((resolve) => {
      bind = resolve
    })
  }
  if (register) {
    settledOutcomeKeys.delete(paneKey)
    outcomeByPane.set(paneKey, entry)
  }
  bind(
    run(entry)
      .catch((error: unknown) => {
        console.warn('[runtime] terminal usage-limit handling failed', { paneKey, error })
        return { outcome: 'unmoved' as const }
      })
      .finally(() => {
        if (register) {
          settleTerminalOutcomeKey(outcomeByPane, settledOutcomeKeys, paneKey, entry.promise)
        }
      })
  )
}

export async function findTerminalLimitPane(
  terminal: AutomaticSwitchTerminalAdapter,
  paneKey: string,
  isRestored: boolean,
  deadline: number,
  now: () => number
): Promise<
  | { timedOut: true; warm?: Promise<boolean> }
  | { timedOut: false; warmReady: boolean; pane: AutomaticSwitchTerminalPane | null }
> {
  const warm =
    terminal.warm?.() ??
    (isRestored && !isTerminalPaneAccountsWarm() ? warmTerminalPaneAccounts() : undefined)
  const warmed = warm ? await awaitWithinDeadline(warm, deadline, now) : null
  if (warmed && !warmed.ok) {
    return { timedOut: true, warm }
  }
  const warmReady = warmed?.value ?? true
  if (terminal.paneForKey) {
    return { timedOut: false, warmReady, pane: terminal.paneForKey(paneKey) }
  }
  const listed = await awaitWithinDeadline(terminal.panes(), deadline, now)
  return listed.ok
    ? { timedOut: false, warmReady, pane: listed.value.find((c) => c.paneKey === paneKey) ?? null }
    : { timedOut: true }
}
