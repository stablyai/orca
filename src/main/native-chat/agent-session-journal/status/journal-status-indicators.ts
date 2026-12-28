import type { JournalLatestStop } from '../context-epochs/journal-stop-turn-end'

export type JournalStatusIndicatorRead = {
  start: number
  floor: number
  /** The host's row-free settlement state accompanies its latest persisted Stop. */
  stop?: JournalLatestStop | null
}
export type JournalStatusIndicators = {
  acceptedSendKey: string
  firstInputSubmissionKey: string | null
  submissionCount: number
  stopping: boolean
}
