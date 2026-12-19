import type { GitHistoryResult } from '../../../../../../shared/git/history/git-history-types'
import type { HostedReviewInfo } from '../../../../../../shared/source-control/hosted-review/hosted-review-contracts'
import type { PrimaryAction } from '../review/source-control-primary-action-types'

export const OLDER_COMMIT = {
  id: '1ca6a06000000000000000000000000000000000',
  displayId: '1ca6a06',
  parentIds: [],
  subject: 'Add settings route tests',
  message: 'Add settings route tests',
  author: 'S. Rivera',
  timestamp: 1_762_000_000_000
}
export const COMMIT = {
  id: '4be1f02000000000000000000000000000000000',
  displayId: '4be1f02',
  parentIds: [OLDER_COMMIT.id],
  subject: 'Move settings sections into tabs',
  message: 'Move settings sections into tabs',
  author: 'S. Rivera',
  timestamp: 1_763_000_000_000
}
export const NEWER_COMMIT = {
  id: '7a883f1700000000000000000000000000000000',
  displayId: '7a883f1',
  parentIds: [COMMIT.id],
  subject: 'Polish settings navigation',
  message: 'Polish settings navigation',
  author: 'S. Rivera',
  timestamp: 1_764_000_000_000
}

/** A branch page whose newest commit is picked, so the scope bar can step both ways. */
export const HISTORY_PAGE: GitHistoryResult = {
  items: [NEWER_COMMIT, COMMIT, OLDER_COMMIT],
  currentRef: {
    id: 'refs/heads/feature/settings-panel',
    name: 'feature/settings-panel',
    revision: NEWER_COMMIT.id
  },
  branch: {
    baseRef: { id: 'refs/remotes/origin/main', name: 'origin/main', revision: 'b1' },
    ahead: 3,
    behind: 0,
    unpushed: 3
  },
  hasIncomingChanges: false,
  hasOutgoingChanges: false,
  hasMore: false,
  limit: 50
}

export const OPEN_REVIEW: HostedReviewInfo = {
  provider: 'github',
  number: 812,
  title: 'Settings panel',
  state: 'open',
  url: 'https://example.com/pr/812',
  status: 'pending',
  updatedAt: '2026-11-20T00:00:00Z',
  mergeable: 'MERGEABLE'
}

export function createPrAction(disabled: boolean): PrimaryAction {
  return {
    kind: 'create_pr',
    label: 'Create PR',
    title: disabled ? 'Push this branch before creating a PR' : 'Create a pull request',
    disabled
  }
}
