import { userOpenKey } from '../../../query/user-open-intent'

/** The key a file pick, Retry or Review's opening tap notes for the open file's next diff read (E9). */
export const reviewDiffOpenKey = (worktreeId: string) => userOpenKey('git-review-diff', worktreeId)
