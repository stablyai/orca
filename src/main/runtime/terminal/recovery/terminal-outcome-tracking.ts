import type { AgentPhase } from '../../../../shared/agent-status/lifecycle/agent-transitions'
import type { TerminalLimitSwitchOutcome } from './terminal-usage-limit-detect'

export type TerminalOutcomeEntry = {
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
