import type {
  AgentJournalMessageItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'

/** The live epoch with the sends accepted after an offer's cursor, read together. */
export type JournalRestartProgress = {
  epoch: string
  acceptedInputs: readonly AgentJournalSubmission[]
}

export type JournalOutgrownChildRead = {
  fence: number
  /** The run's first fence when its agent was reattached at `fence`; rows since then are its own. */
  launchFence?: number
  readSavedRefusals?: boolean
  nextClientMessageId?: string
}

export type JournalOutgrownChild = {
  refusedModels?: string[]
  /** The CLI version the saved refusals name, for an agent that has not reported its own yet. */
  refusedCliVersion?: string
  signedOut: boolean
  limitedTurn?: { turnItemId: string; resetsAt?: number }
  newestTurnCompletedAt: number | undefined
  nextMessage: AgentJournalMessageItem | null
}

export type JournalExecutionOutputProbe = {
  afterSequence: number
  scopedTurns: readonly { index: number; turnItemId: string }[]
  unscopedSpans: readonly {
    index: number
    startSequence: number
    startSequenceIndex: number
    endSequence?: number
    endSequenceIndex?: number
  }[]
}
