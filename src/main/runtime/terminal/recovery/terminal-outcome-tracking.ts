import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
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
  worktreeId?: string
  originalPtyId?: string
  incarnationId?: string | null
  stateStartedAt: number
  turnEndedAt: number
  promise: Promise<TerminalLimitSwitchOutcome>
  settled?: TerminalLimitSwitchOutcome
  failure?: AgentSessionFailureFact
  reasonText?: string
  ptyReplaced?: true
  replacementPtyId?: string
  alertDelivered?: true
  superseded?: true
  waiters?: Set<() => void>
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

type ReadRow = (paneKey: string) => AgentStatusIpcPayload | null

export const notifyTerminalOutcomeSuperseded = (e?: TerminalOutcomeEntry): void => {
  if (e && !e.superseded) {
    e.superseded = true
    const ws = e.waiters
    e.waiters = undefined
    ws?.forEach((fn) => fn())
  }
}

const nextPruneAt = new WeakMap<Set<string>, number>()

export function pruneSettledTerminalOutcomes(
  outcomeByPane: OutcomeByPane,
  settledOutcomeKeys: Set<string>,
  readRow?: ReadRow
): void {
  if (settledOutcomeKeys.size <= (nextPruneAt.get(settledOutcomeKeys) ?? 64)) {
    return
  }
  const detached: string[] = []
  for (const k of settledOutcomeKeys) {
    const e = outcomeByPane.get(k)
    if (!e || e.superseded) {
      detached.push(k)
    } else if (!e.waiting) {
      const r = readRow?.(k)
      if (
        !r ||
        (e.stateStartedAt !== r.stateStartedAt && e.turnEndedAt !== terminalRowTurnEndedAt(r))
      ) {
        detached.push(k)
      }
    }
  }
  for (const k of detached.slice(0, Math.max(0, detached.length - 64))) {
    settledOutcomeKeys.delete(k)
    outcomeByPane.delete(k)
  }
  nextPruneAt.set(settledOutcomeKeys, Math.max(64, settledOutcomeKeys.size * 2))
}

export function noteWorkingTerminalSupersession(
  change: { kind: string; paneKey: string; to?: string; fromTitle?: boolean; phase?: string },
  outcomeByPane: OutcomeByPane,
  readHookRow: ReadRow,
  clearWaiting: (paneKey: string) => void
): void {
  if (change.kind !== 'moved' || change.to !== 'working') {
    return
  }
  const prev = outcomeByPane.get(change.paneKey)
  const row = prev ? readHookRow(change.paneKey) : null
  if (
    prev &&
    row?.state === 'working' &&
    (row.turnStartedAt ?? row.stateStartedAt) > prev.stateStartedAt
  ) {
    notifyTerminalOutcomeSuperseded(prev)
  }
  clearWaiting(change.paneKey)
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
  promise: Promise<TerminalLimitSwitchOutcome>,
  readHookRow?: ReadRow
): void {
  if (outcomeByPane.get(paneKey)?.promise !== promise) {
    return
  }
  settledOutcomeKeys.delete(paneKey)
  settledOutcomeKeys.add(paneKey)
  pruneSettledTerminalOutcomes(outcomeByPane, settledOutcomeKeys, readHookRow)
}

// Registered outcomes make worker turn-stop reports and alerts wait for the switch.
export function trackTerminalOutcome(
  outcomeByPane: OutcomeByPane,
  settledOutcomeKeys: Set<string>,
  paneKey: string,
  row: { stateStartedAt: number; mainAgent?: { stateStartedAt?: number } },
  run: (entry: TerminalOutcomeEntry) => Promise<TerminalLimitSwitchOutcome>,
  register: boolean,
  meta?: Partial<
    Pick<TerminalOutcomeEntry, 'worktreeId' | 'originalPtyId' | 'incarnationId' | 'failure'>
  > & {
    readHookRow?: ReadRow
  }
): void {
  let bind!: (p: Promise<TerminalLimitSwitchOutcome>) => void
  const entry: TerminalOutcomeEntry = {
    ...meta,
    stateStartedAt: row.stateStartedAt,
    turnEndedAt: terminalRowTurnEndedAt(row),
    promise: new Promise<TerminalLimitSwitchOutcome>((resolve) => {
      bind = resolve
    })
  }
  if (register) {
    notifyTerminalOutcomeSuperseded(outcomeByPane.get(paneKey))
    settledOutcomeKeys.delete(paneKey)
    outcomeByPane.set(paneKey, entry)
  }
  bind(
    run(entry)
      .catch((error: unknown) => {
        console.warn('[runtime] terminal usage-limit handling failed', { paneKey, error })
        return { outcome: 'unmoved' as const }
      })
      .then((o) => ((entry.settled = o), o))
      .finally(() => {
        if (register) {
          settleTerminalOutcomeKey(
            outcomeByPane,
            settledOutcomeKeys,
            paneKey,
            entry.promise,
            meta?.readHookRow
          )
        }
      })
  )
}
