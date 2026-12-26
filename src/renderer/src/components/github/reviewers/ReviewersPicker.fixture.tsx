import { defineFixture } from '../../../component-fixtures/component-fixture'
import { PRReviewersPanel as DialogReviewersPanel } from '@/components/github-item-dialog/land-pull-request/pr-reviewers-panel'
import { PRReviewersPanel as PageReviewersPanel } from '@/components/pull-request-page/reviewers/panel'
import { PRReviewCell } from '@/components/task-page/github/pull-requests/ReviewCell'
import type { GitHubAssignableUser } from '../../../../../shared/github/pull-requests/pull-request-types'
import type { GitHubWorkItem } from '../../../../../shared/github/work-items/work-item-types'

const noop = (): void => {}

function user(login: string, name: string | null, color: string): GitHubAssignableUser {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="${color}"/></svg>`
  return { login, name, avatarUrl: `data:image/svg+xml,${encodeURIComponent(svg)}` }
}

const requested = user('sample-reviewer', 'Sample Reviewer', 'teal')
const users = [
  requested,
  user('sample-approver', 'Sample Approver', 'olive'),
  user('sample-teammate', null, 'purple')
]

const item: GitHubWorkItem = {
  id: 'pr-12',
  type: 'pr',
  number: 12,
  title: 'Sample pull request',
  state: 'open',
  url: 'https://github.com/sample-org/sample-repo/pull/12',
  labels: [],
  updatedAt: '2026-01-05T09:00:00Z',
  author: 'sample-author',
  repoId: 'sample-repo',
  prRepo: { owner: 'sample-org', repo: 'sample-repo' },
  reviewRequests: [requested],
  latestReviews: [{ login: 'sample-approver', state: 'APPROVED', avatarUrl: users[1].avatarUrl }],
  reviewDecision: null
}

const panelProps = {
  item,
  loading: false,
  repoPath: '/sample/repo',
  onReviewersRequested: noop,
  onMutated: noop
}

const openPicker = {
  setup: () => {
    window.api.gh.listAssignableUsersBySlug = async () => ({ ok: true, users })
  },
  interact: async (frame: HTMLElement) => {
    frame.querySelector<HTMLElement>('[aria-haspopup="dialog"]')?.click()
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
}

export const dialogPanel = defineFixture({
  ...openPicker,
  width: 420,
  render: () => (
    <div className="min-h-80 p-3">
      <DialogReviewersPanel {...panelProps} />
    </div>
  )
})

export const pagePanel = defineFixture({
  ...openPicker,
  width: 420,
  render: () => (
    <div className="min-h-80 p-3">
      <PageReviewersPanel {...panelProps} />
    </div>
  )
})

export const taskCell = defineFixture({
  ...openPicker,
  width: 420,
  render: () => (
    <div className="min-h-80 p-3">
      <PRReviewCell
        item={item}
        repo={null}
        workItemMutation={{ run: async () => 'stale', isIntentPending: () => false }}
      />
    </div>
  )
})
