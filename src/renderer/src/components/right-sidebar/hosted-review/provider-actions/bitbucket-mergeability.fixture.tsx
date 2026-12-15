import { BitbucketMergeabilitySummary } from './BitbucketMergeabilitySummary'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { ConfirmationDialogContext } from '../../../dismiss/confirmation/confirmation-dialog-context'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import HostedReviewActions from './HostedReviewActions'

const decline = async () => false
const repo: Repo = {
  id: 'fixture-repo',
  path: '/seeded/widgets',
  displayName: 'Widgets',
  badgeColor: '',
  addedAt: 0
}
const worktree: Worktree = {
  id: 'fixture-worktree',
  repoId: repo.id,
  displayName: 'Update checkout',
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0,
  path: '/seeded/widgets',
  head: 'seeded-head',
  branch: 'update-checkout',
  isBare: false,
  isMainWorktree: false
}

export const blocked = defineFixture({
  width: 360,
  render: () => (
    <ConfirmationDialogContext.Provider value={decline}>
      <div className="space-y-3 bg-background p-3 text-foreground">
        <div className="text-xs font-semibold">Bitbucket PR #42 · Update checkout</div>
        <div className="text-xs text-muted-foreground">Build passed</div>
        <HostedReviewActions
          review={{
            provider: 'bitbucket',
            number: 42,
            state: 'open',
            status: 'success',
            mergeable: 'CONFLICTING',
            bitbucketMergeability: {
              state: 'blocked',
              complete: true,
              checks: [
                {
                  label: 'Git mergeability',
                  detail: 'Source and destination branches have merge conflicts.',
                  blocking: true,
                  status: 'FAILED',
                  conflicts: true
                },
                {
                  label: 'minimum approvals',
                  detail: 'Required minimum approvals: 2. Current approval count: 1.',
                  blocking: true,
                  status: 'FAILED',
                  conflicts: false
                },
                {
                  label: 'Security scan',
                  detail: 'Dependency review recommended.',
                  blocking: false,
                  status: 'FAILED',
                  conflicts: false
                }
              ]
            }
          }}
          repo={repo}
          worktree={worktree}
          onRefreshReview={async () => {}}
        />
      </div>
    </ConfirmationDialogContext.Provider>
  )
})

export const unreadable = defineFixture({
  width: 360,
  render: () => (
    <div className="bg-background p-3 text-foreground">
      <BitbucketMergeabilitySummary summary={{ state: 'unknown', complete: false, checks: [] }} />
    </div>
  )
})

export const advisory = defineFixture({
  width: 360,
  render: () => (
    <div className="bg-background p-3 text-foreground">
      <BitbucketMergeabilitySummary
        summary={{
          state: 'clear',
          complete: true,
          checks: [
            {
              label: 'Security scan',
              detail: 'Dependency review recommended.',
              blocking: false,
              status: 'FAILED',
              conflicts: false
            }
          ]
        }}
      />
    </div>
  )
})
