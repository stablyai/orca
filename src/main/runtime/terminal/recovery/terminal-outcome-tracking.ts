import type { TerminalLimitSwitchOutcome } from './terminal-usage-limit-detect'

type OutcomeByPane = Map<
  string,
  { stateStartedAt: number; promise: Promise<TerminalLimitSwitchOutcome>; superseded?: true }
>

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
  row: { stateStartedAt: number },
  handled: Promise<TerminalLimitSwitchOutcome>,
  register: boolean
): void {
  const promise: Promise<TerminalLimitSwitchOutcome> = handled
    .catch((error: unknown) => {
      console.warn('[runtime] terminal usage-limit handling failed', { paneKey, error })
      return { outcome: 'unmoved' as const }
    })
    .finally(() => {
      if (register) {
        settleTerminalOutcomeKey(outcomeByPane, settledOutcomeKeys, paneKey, promise)
      }
    })
  if (register) {
    settledOutcomeKeys.delete(paneKey)
    outcomeByPane.set(paneKey, { stateStartedAt: row.stateStartedAt, promise })
  }
}
