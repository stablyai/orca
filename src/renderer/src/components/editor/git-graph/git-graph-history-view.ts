import type { GitHistoryResult } from '../../../../../shared/git/history/git-history-types'

export type GitGraphHistoryView = {
  result?: GitHistoryResult
  error?: string
  loading: boolean
  selectedId?: string
  revealId?: string
  /** The user closed the commit details panel; selecting a commit opens it again. */
  detailsClosed?: boolean
}
