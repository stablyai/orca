import type { JournalStopSettleFact } from '../writing/journal-writer-host-facts'

export type JournalRequestMark = {
  kind: 'turn' | 'refused-send'
  id: string
  mark: string
  fence: number
  clientMessageId?: string
  /** The original task was rejected before the provider took it. */
  undeliveredTaskDispatchId?: string
  turnState?: string
  commandTurn?: true
  personStopped?: boolean
  linkedTurnItemId?: string
  linked?: JournalRequestMark
}

export type JournalRequestOutcome = Omit<JournalRequestMark, 'mark' | 'linked'> & {
  outcome: 'failure' | 'interruption'
  linked?: JournalRequestOutcome
}

export type JournalRequestEvent = {
  epoch: string
  sequence: number
  cleared: boolean
  startedTurns: string[]
  outcomes: JournalRequestOutcome[]
}

export type JournalRequestFailureRead =
  | { kind: 'request-failure'; requestKind: JournalRequestMark['kind']; id: string }
  | {
      kind: 'running-request'
      stopSettle?: JournalStopSettleFact
      exit?: { fence: number; observedAt: number }
    }
