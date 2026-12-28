import { ReverseIndexedMap } from '#shared/collections/reverse-indexed-map'
import type {
  AutomaticAccountSwitchCut,
  AutomaticSwitchOnwardCause,
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import { awaitWithinDeadline } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  isTerminalPaneAccountsWarm,
  warmTerminalPaneAccounts
} from '../../../pty/pane/terminal-pane-account-registry'
import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import { paneIdentityKey } from '#shared/workspace-layout/stable-pane-id'
import type { AgentPaneChange } from '../../../agent-hooks/observations/agent-transition-detector'
import { claudeLimitTurnEnd, type Turn } from './claude-terminal-limit'
import { liveClaudeOpening, matchesClaudeOpening } from './claude-terminal-onward-gate'
import type {
  TerminalLimitSwitchOutcome,
  TerminalUsageLimitDeps
} from './terminal-usage-limit-detect'

export type PendingTerminalOnward = {
  provider: AutomaticSwitchProvider
  originalCut: AutomaticAccountSwitchCut['cut']
  originalId: string
  cutId: string
  ptyId: string
  incarnationId: string | null | undefined
  accountId: string
  sourceAccountId: string | null
  sessionId?: string
  accepted?: boolean
  /** Other activity came first. The refusal history stands, a sign-out is not trusted. */
  superseded?: boolean
  hop: number
  launchToken?: string
  opening?: { turnStartedAt: number; launchToken?: string; sessionId?: string }
}

export class PendingDeliveries extends ReverseIndexedMap<string, PendingTerminalOnward, string> {
  readonly claude = new Set<string>()

  constructor() {
    super((entry) => [entry.ptyId])
  }

  getClaude(key: string): PendingTerminalOnward | undefined {
    return this.claude.has(key) ? this.get(key) : undefined
  }

  override set(key: string, value: PendingTerminalOnward): this {
    if (value.provider === 'claude') {
      this.claude.add(key)
    } else {
      this.claude.delete(key)
    }
    return super.set(key, value)
  }

  override delete(key: string): boolean {
    this.claude.delete(key)
    return super.delete(key)
  }

  override clear(): void {
    this.claude.clear()
    super.clear()
  }
}

export type ActiveTerminalOnward = PendingTerminalOnward & {
  signedOutAt: number
  cause?: AutomaticSwitchOnwardCause
  resetsAt?: number
}

export const isManagedQuota = (pending: ActiveTerminalOnward) =>
  pending.cause === 'quota' && pending.provider !== 'antigravity'

export type TerminalOutcomeEntry = {
  alertAt?: number
  releasedAt?: number
  cancelAlert?: () => void
  finishAlert?: (result?: TerminalLimitSwitchOutcome) => void
  alertReason?: string
  // Retry an unopened database (undefined) on hydration. Keep a confirmed absence (null).
  dispatchId?: string | null
  onward?: ActiveTerminalOnward | null
  stateStartedAt: number
  turnEndedAt: number
  promise: Promise<TerminalLimitSwitchOutcome>
  superseded?: true
  unhydrated?: true
  resolvedAccount?: true
}

type OutcomeByPane = Map<string, TerminalOutcomeEntry>

type OutcomeRow = Turn & {
  stateStartedAt: number
  state?: string
  mainAgent?: { stateStartedAt?: number; outcome?: string }
}

export const terminalRowTurnEndedAt = (row: OutcomeRow): number =>
  claudeLimitTurnEnd(row) ?? row.mainAgent?.stateStartedAt ?? row.stateStartedAt

export function trackTerminalWorkingTurn(
  change: AgentPaneChange,
  snapshot: ReturnType<TerminalUsageLimitDeps['readHookRow']> | undefined,
  outcomes: OutcomeByPane,
  pendingByPane: PendingDeliveries | undefined,
  deps: Pick<TerminalUsageLimitDeps, 'readHookRow'>
): void {
  const beganWorking =
    (change.kind === 'moved' && change.to === 'working') ||
    (change.kind === 'seeded' && change.fromTitle && change.phase === 'working')
  const previousStop = beganWorking ? outcomes.get(change.paneKey) : undefined
  const row = snapshot === undefined && previousStop ? deps.readHookRow(change.paneKey) : snapshot
  if (
    previousStop &&
    (!row ||
      (!previousStop.resolvedAccount && terminalRowTurnEndedAt(row) !== previousStop.turnEndedAt))
  ) {
    previousStop.superseded = true
    previousStop.unhydrated = undefined
  }
  if (!pendingByPane || !row) {
    return
  }
  // OSC may already have moved the pane to working before the opening hook arrives.
  const openingNotice =
    change.kind === 'observed'
      ? change.phase === 'working'
      : change.kind === 'moved' && snapshot === undefined
  if (openingNotice && liveClaudeOpening(row)) {
    const key = paneIdentityKey(change.paneKey)
    const pending = pendingByPane.getClaude(key)
    // Late work of the replaced process neither opens nor cancels the resumed launch's turn.
    if (pending && row.launchToken === pending.launchToken) {
      pending.opening ??= {
        turnStartedAt: row.turnStartedAt,
        launchToken: row.launchToken,
        sessionId: row.providerSession?.id
      }
      if (!matchesClaudeOpening(pending, row)) {
        pendingByPane.delete(key)
      }
    }
  }
}

export const isTerminalOutcomeHandled = (
  entry: TerminalOutcomeEntry | undefined,
  row: OutcomeRow | null
): boolean => {
  if (!entry || !row) {
    return false
  }
  const end =
    row.state === 'working' && row.mainAgent?.outcome === 'failure'
      ? terminalRowTurnEndedAt(row)
      : claudeLimitTurnEnd(row)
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
  row: OutcomeRow | null,
  atRest: boolean
): boolean =>
  current === retry &&
  retry.unhydrated === true &&
  !retry.superseded &&
  row !== null &&
  (row.stateStartedAt === retry.stateStartedAt || row.state === 'done') &&
  terminalRowTurnEndedAt(row) === retry.turnEndedAt &&
  atRest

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
    outcomeByPane.get(oldest)?.finishAlert?.()
    outcomeByPane.delete(oldest)
  }
}

// Registered outcomes make worker turn-stop reports wait for the switch.
export function trackTerminalOutcome(
  outcomeByPane: OutcomeByPane,
  settledOutcomeKeys: Set<string>,
  paneKey: string,
  row: OutcomeRow,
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
    outcomeByPane.get(paneKey)?.cancelAlert?.()
    outcomeByPane.set(paneKey, entry)
  }
  bind(
    run(entry)
      .catch((error: unknown) => {
        console.warn('[runtime] terminal usage-limit handling failed', { paneKey, error })
        return { outcome: 'unmoved' as const }
      })
      .then((result) => {
        entry.finishAlert?.(result)
        if (register) {
          settleTerminalOutcomeKey(outcomeByPane, settledOutcomeKeys, paneKey, entry.promise)
        }
        return result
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
