import type {
  AntigravityJournalTurn,
  PositionedJournalItem
} from './antigravity-transcript-turn-matching'

export type CompactRootJournalItem =
  | {
      kind: 'turn'
      itemId: string
      sequence: number
      sequenceIndex: number
      turnId: string
      userItemId?: string
      failedWithoutProviderTurn: boolean
      commandTurn: boolean
      ownership: 'own' | 'foreign' | 'minted'
    }
  | {
      kind: 'message'
      itemId: string
      sequence: number
      sequenceIndex: number
      role: 'user' | 'assistant'
      text: string
      hasNonText: boolean
      command: boolean
      scopedTurnId?: string
      ownLegacyStep: boolean
      foreignLegacyItem: boolean
      orcaClientMessageId?: string
    }

export type AntigravityJournalView = {
  physicalCursor: { epoch: string; sequence: number }
  hasActiveWork: boolean
  tooLarge: boolean
  hasRows: boolean
  contextFloorSequence: number
  hasPriorConversation: boolean
  conversationFloorPosition: PositionedJournalItem | null
  queuedSubmissionIds: ReadonlySet<string>
  journalTurns: readonly AntigravityJournalTurn[]
  keptStepRevisions: ReadonlyMap<string, { revision: number; bodyDigest: string }>
}
