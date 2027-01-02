import { userOpenKey } from '../../../query/user-open-intent'

/** The key a file pick, Retry or Review's opening tap notes, so the open file's next diff read may start a stopped WSL distro. */
export const reviewDiffOpenKey = (worktreeId: string) => userOpenKey('git-review-diff', worktreeId)
