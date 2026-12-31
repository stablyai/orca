import type { JournalAccountMove } from './journal-account-move'
import type {
  AgentJournalSubmission,
  AgentJournalTurnLifecycle
} from '#shared/agent-session/journal/agent-session-journal-types'

/** One named input-evidence population; each answer is a plain record of the same kind. */
export type JournalInputSingleRead =
  | { kind: 'first-queued' }
  | { kind: 'latest-submission'; fence: number }
  | { kind: 'entered-submissions' }
  | { kind: 'sending-submissions' }
  | { kind: 'recoverable-submissions' }
  | { kind: 'pending-submissions' }
  | { kind: 'waiting-person' }
  | { kind: 'accepted-submissions' }
  | { kind: 'capture-keys'; present: readonly string[] }
  | { kind: 'unsettled-submissions' }
  | { kind: 'recovered-unknown-ids' }
  | { kind: 'linked-to'; messageId: string }
  | { kind: 'latest-accepted-handover' }
  | { kind: 'input-for-item'; itemId: string }
  | { kind: 'input-ordinal'; clientMessageId: string }
  | { kind: 'input-count' }
  | { kind: 'sent-after'; sequence: number }
  | { kind: 'accepted-after'; sequence: number }
  | { kind: 'accepted-inputs-after'; sequence: number }
  | { kind: 'signed-out-at'; fence: number }
  | { kind: 'submission-at'; sequence: number }
  | { kind: 'stopped-history-inputs'; excluding: string; afterSequence?: number }
  | { kind: 'account-move'; recovering: boolean; messageId?: string; switchedCut?: string }
  | { kind: 'newest-turn' }
  | {
      kind: 'earlier-operations'
      operationIds: readonly string[]
      beforeSequence: number
      epoch?: string
    }

/** A batch answers several reads from one snapshot, for a consumer that needs them coherent. */
export type JournalInputRead =
  | JournalInputSingleRead
  | { kind: 'batch'; reads: readonly JournalInputSingleRead[] }

type SubmissionsKind =
  | 'entered-submissions'
  | 'sending-submissions'
  | 'recoverable-submissions'
  | 'pending-submissions'
  | 'unsettled-submissions'
  | 'linked-to'
  | 'accepted-inputs-after'
  | 'stopped-history-inputs'

export type JournalInputSingleReadResult =
  | {
      kind: 'first-queued' | 'input-for-item' | 'submission-at' | 'latest-submission'
      submission: AgentJournalSubmission | undefined
    }
  | { kind: SubmissionsKind; submissions: AgentJournalSubmission[] }
  | {
      kind: 'accepted-submissions'
      submissions: AgentJournalSubmission[]
      latestReceiptSequence: number
    }
  | { kind: 'recovered-unknown-ids'; ids: string[] }
  /** Exact input-key membership at this read, including supplied rendered prompt keys. */
  | { kind: 'capture-keys'; keys: string[] }
  | { kind: 'latest-accepted-handover'; sequence: number }
  /** Infinity for an input this chat never recorded, as the ordinal index answers. */
  | { kind: 'input-ordinal'; ordinal: number }
  | { kind: 'input-count'; count: number }
  | { kind: 'sent-after' | 'accepted-after' | 'signed-out-at' | 'waiting-person'; answer: boolean }
  | { kind: 'account-move'; move: JournalAccountMove | null }
  | { kind: 'newest-turn'; turn: AgentJournalTurnLifecycle | null }
  | { kind: 'earlier-operations'; earliestSequence: number | null }

export type JournalInputReadResult =
  | JournalInputSingleReadResult
  | { kind: 'batch'; results: JournalInputSingleReadResult[] }

export type JournalInputAnswer<K extends JournalInputRead['kind']> =
  JournalInputReadResult extends infer R
    ? R extends { kind: infer RK }
      ? K extends RK
        ? R & { kind: K }
        : never
      : never
    : never

export type JournalInputReader = <K extends JournalInputRead['kind']>(
  operation: Extract<JournalInputRead, { kind: K }>
) => Promise<JournalInputAnswer<K>>
