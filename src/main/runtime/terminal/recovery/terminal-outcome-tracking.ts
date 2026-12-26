import type {
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import { awaitWithinDeadline } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  isTerminalPaneAccountsWarm,
  warmTerminalPaneAccounts
} from '../identity/terminal-pane-account-registry'
import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import { paneIdentityKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import { liveClaudeOpening } from './claude-terminal-onward-gate'
import { claudeLimitTurnEnd, type Turn } from './claude-terminal-limit'
import type {
  TerminalLimitSwitchOutcome,
  TerminalUsageLimitDeps
} from './terminal-usage-limit-detect'
import type { ActiveTerminalOnward, PendingTerminalOnward } from './terminal-usage-limit-onward'

export type TerminalOutcomeEntry = {
  isClaude?: true
  // Retry an unopened database (undefined) on hydration. Keep a confirmed absence (null).
  dispatchId?: string | null
  onward?: ActiveTerminalOnward | null
  stateStartedAt: number
  turnEndedAt: number
  promise: Promise<TerminalLimitSwitchOutcome>
  superseded?: true
  unhydrated?: true
  resolvedAccount?: true
  // A reattach under another tab can take over until the original terminal has been replaced.
  waitingUnder?: string
  opening?: { turnStartedAt: number; launchToken?: string; sessionId?: string }
}

type OutcomeByPane = Map<string, TerminalOutcomeEntry>

type OutcomeRow = Turn & {
  stateStartedAt: number
  mainAgent?: { stateStartedAt?: number }
}

export const terminalRowTurnEndedAt = (row: OutcomeRow): number =>
  claudeLimitTurnEnd(row) ?? row.mainAgent?.stateStartedAt ?? row.stateStartedAt

export function trackTerminalWorkingTurn(
  change: AgentPaneChange,
  previousStop: TerminalOutcomeEntry | undefined,
  pendingByPane: ReadonlyMap<string, PendingTerminalOnward>,
  deps: Pick<TerminalUsageLimitDeps, 'readHookRow'>
): void {
  const pending =
    change.kind !== 'seeded' && pendingByPane.size
      ? pendingByPane.get(paneIdentityKey(change.paneKey))
      : undefined
  if (
    change.kind === 'observed' &&
    (!previousStop?.isClaude || !previousStop.resolvedAccount || previousStop.opening) &&
    (pending?.provider !== 'claude' || pending.opening)
  ) {
    return
  }
  const row =
    previousStop || pending?.provider === 'claude' ? deps.readHookRow(change.paneKey) : null
  if (change.kind !== 'seeded' && row?.agentType === 'claude') {
    const opening = liveClaudeOpening(row)
    if (previousStop?.resolvedAccount) {
      previousStop.opening ??= opening
    }
    if (pending?.provider === 'claude') {
      pending.opening ??= opening
    }
  }
  if (
    change.kind !== 'observed' &&
    previousStop &&
    (!row ||
      (!previousStop.resolvedAccount && terminalRowTurnEndedAt(row) !== previousStop.turnEndedAt))
  ) {
    previousStop.superseded = true
    previousStop.unhydrated = undefined
  }
}

export function terminalOutcomeForPane(
  entry: TerminalOutcomeEntry | undefined,
  paneKey: string,
  isRestored: boolean
) {
  return isRestored && entry?.waitingUnder && entry.waitingUnder !== paneKey ? undefined : entry
}

export const isTerminalOutcomeHandled = (
  entry: TerminalOutcomeEntry | undefined,
  row: OutcomeRow | null
): boolean => {
  if (!entry || !row) {
    return false
  }
  const end = claudeLimitTurnEnd(row)
  if (end !== undefined && end !== entry.turnEndedAt) {
    return false
  }
  const same =
    entry.stateStartedAt === row.stateStartedAt ||
    (Boolean(entry.resolvedAccount || entry.unhydrated || entry.superseded) &&
      entry.turnEndedAt === terminalRowTurnEndedAt(row))
  if (same && entry.stateStartedAt !== row.stateStartedAt) {
    entry.stateStartedAt = row.stateStartedAt
  }
  return same && !entry.unhydrated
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

export const seededLocalPaneChange = (paneKey: string, phase: AgentPhase, at: number) => ({
  kind: 'seeded' as const,
  paneKey,
  workspace: { worktreeId: '', sshHostId: null },
  phase,
  at
})

/** The switch itself sent the limited work on under another account. */
export const isLimitSwitchContinued = (outcome: TerminalLimitSwitchOutcome): boolean =>
  outcome.outcome === 'moved' && outcome.continued

export function awaitTerminalOutcome(
  entry: TerminalOutcomeEntry | undefined,
  stateStartedAt: number
): Promise<TerminalLimitSwitchOutcome> | null {
  return entry && (entry.stateStartedAt === stateStartedAt || entry.turnEndedAt === stateStartedAt)
    ? entry.promise.then((outcome) => {
        // The continuation's own turn can show in the title before its status row and look like a new one.
        if (entry.superseded && !isLimitSwitchContinued(outcome)) {
          return { outcome: 'superseded' }
        }
        return entry.unhydrated && entry.dispatchId && outcome.outcome === 'unmoved'
          ? { ...outcome, mayContinue: true }
          : outcome
      })
    : null
}

export function settleTerminalOutcomeKey(
  outcomeByPane: OutcomeByPane,
  settledOutcomeKeys: Set<string>,
  paneKey: string,
  promise: Promise<TerminalLimitSwitchOutcome>
): void {
  if (outcomeByPane.get(paneKey)?.promise !== promise) {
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
  row: OutcomeRow & { paneKey?: string },
  run: (entry: TerminalOutcomeEntry) => Promise<TerminalLimitSwitchOutcome>,
  register: boolean,
  readHookRow?: TerminalUsageLimitDeps['readHookRow']
): void {
  let bind!: (p: Promise<TerminalLimitSwitchOutcome>) => void
  const entry: TerminalOutcomeEntry = {
    waitingUnder: row.paneKey,
    isClaude: row.agentType === 'claude' ? true : undefined,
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
        if (entry.waitingUnder && readHookRow?.(entry.waitingUnder)) {
          entry.waitingUnder = undefined
        }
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
