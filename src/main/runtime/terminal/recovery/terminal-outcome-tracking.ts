import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import type {
  AutomaticSwitchProvider,
  AutomaticSwitchTerminalLimit
} from '../../../providers/accounts/automatic-switch-adapter'
import type { TerminalLimitSwitchOutcome } from './terminal-usage-limit-detect'

export type TerminalWaitingStop = {
  provider: AutomaticSwitchProvider
  paneKey: string
  row: AgentStatusIpcPayload
  limit: AutomaticSwitchTerminalLimit
  ptyId: string
  incarnationId: string | null | undefined
  account: string | null
  nextDueAt: number | null
  inFlight?: boolean
}

export type TerminalOutcomeEntry = {
  stateStartedAt: number
  turnEndedAt: number
  promise: Promise<TerminalLimitSwitchOutcome>
  superseded?: true
  unhydrated?: true
  resolvedAccount?: true
  waiting?: TerminalWaitingStop
}

export function earliestReliableTerminalResetAt(
  limit: AutomaticSwitchTerminalLimit,
  cooldowns: Readonly<Record<string, number>> | undefined,
  now: number
): number | null {
  let earliest: number | null = null
  const consider = (ts: number | undefined) => {
    if (typeof ts === 'number' && Number.isFinite(ts) && ts > now) {
      earliest = earliest === null ? ts : Math.min(earliest, ts)
    }
  }
  consider(limit.resetsAt)
  if (cooldowns) {
    for (const until of Object.values(cooldowns)) {
      consider(until)
    }
  }
  return earliest
}

type OutcomeByPane = Map<string, TerminalOutcomeEntry>

export const terminalRowTurnEndedAt = (row: {
  stateStartedAt: number
  mainAgent?: { stateStartedAt?: number }
}): number => row.mainAgent?.stateStartedAt ?? row.stateStartedAt

export const isTerminalOutcomeHandled = (
  entry: TerminalOutcomeEntry | undefined,
  row: { stateStartedAt: number; mainAgent?: { stateStartedAt?: number } }
): boolean => {
  if (!entry || entry.unhydrated) {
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

export const seededLocalPaneChange = (paneKey: string, phase: AgentPhase, at: number) => ({
  kind: 'seeded' as const,
  paneKey,
  workspace: { worktreeId: '', sshHostId: null },
  phase,
  at
})

export function markTerminalOutcomeResolvedAccount(
  outcomeByPane: OutcomeByPane,
  paneKey: string,
  stateStartedAt: number
): void {
  const entry = outcomeByPane.get(paneKey)
  if (entry?.stateStartedAt === stateStartedAt) {
    entry.resolvedAccount = true
  }
}

export function markTerminalOutcomeUnhydrated(
  outcomeByPane: OutcomeByPane,
  paneKey: string,
  stateStartedAt: number,
  isRestored?: boolean
): void {
  const entry = outcomeByPane.get(paneKey)
  if (isRestored && entry?.stateStartedAt === stateStartedAt) {
    entry.unhydrated = true
  }
}

export function pruneSettledTerminalOutcomes(
  outcomeByPane: OutcomeByPane,
  settledOutcomeKeys: Set<string>
): void {
  for (const oldest of settledOutcomeKeys) {
    if (settledOutcomeKeys.size <= 64) {
      break
    }
    if (outcomeByPane.get(oldest)?.waiting) {
      continue
    }
    settledOutcomeKeys.delete(oldest)
    outcomeByPane.delete(oldest)
  }
}

export function noteWorkingTerminalSupersession(
  change: { kind: string; paneKey: string; to?: string; fromTitle?: boolean; phase?: string },
  outcomeByPane: OutcomeByPane,
  readHookRow: (paneKey: string) => unknown,
  clearWaiting: (paneKey: string) => void
): void {
  if (
    (change.kind === 'moved' && change.to === 'working') ||
    (change.kind === 'seeded' && change.fromTitle && change.phase === 'working')
  ) {
    const prev = outcomeByPane.get(change.paneKey)
    if (prev && !readHookRow(change.paneKey)) {
      prev.superseded = true
    }
    clearWaiting(change.paneKey)
  }
}

export function clearPendingOnwardByPtyId(
  map: Map<string, { ptyId: string }>,
  ptyId: string
): void {
  for (const [k, p] of map) {
    if (p.ptyId === ptyId) {
      map.delete(k)
    }
  }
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
  pruneSettledTerminalOutcomes(outcomeByPane, settledOutcomeKeys)
}

// Registered outcomes make worker turn-stop reports wait for the switch.
export function trackTerminalOutcome(
  outcomeByPane: OutcomeByPane,
  settledOutcomeKeys: Set<string>,
  paneKey: string,
  row: { stateStartedAt: number; mainAgent?: { stateStartedAt?: number } },
  run: () => Promise<TerminalLimitSwitchOutcome>,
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
    run()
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
