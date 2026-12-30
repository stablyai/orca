import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '../../../dismiss/confirmation/confirmation-dialog'
import { GITHUB_PR_TASK_GRID_CLASS } from '../../task-page-source-context'
import type { TaskPageGroups } from '../../task-page-groups'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { TaskPageGitHubViewerPullRequestList } from './ViewerPullRequestList'
import type {
  ViewerPullRequestFailure,
  ViewerPullRequestList
} from './use-task-page-github-viewer-pull-requests'

// Synthetic data only: invented organizations, repositories, people and titles.
const sampleProject: Repo = {
  id: 'fixture-project',
  path: '/fixture/sample-app',
  displayName: 'sample-app',
  badgeColor: '#2563eb',
  addedAt: 0
}

const hoursAgo = (hours: number): string => new Date(Date.now() - hours * 3_600_000).toISOString()

function pullRequest(
  owner: string,
  repo: string,
  number: number,
  title: string,
  extra: Partial<GitHubWorkItem> = {}
): GitHubWorkItem {
  return {
    id: `pr:${number}`,
    type: 'pr',
    number,
    title,
    state: 'open',
    url: `https://github.com/${owner}/${repo}/pull/${number}`,
    labels: [],
    updatedAt: hoursAgo(number % 7),
    createdAt: hoursAgo(number % 7),
    author: 'sample-teammate',
    authorAvatarUrl: 'data:,',
    prRepo: { owner, repo },
    repoId: '',
    repoHostId: 'local',
    ...extra
  }
}

const reviewRequests: GitHubWorkItem[] = [
  pullRequest('sample-org', 'sample-app', 214, 'Retry webhook deliveries with backoff', {
    repoId: sampleProject.id,
    checksSummary: { state: 'success', total: 4, passed: 4, failed: 0, pending: 0, neutral: 0 }
  }),
  pullRequest('sample-org', 'sample-infra', 88, 'Move staging buckets to the new region', {
    author: 'sample-ops',
    labels: ['infra']
  }),
  pullRequest('other-org', 'sample-sdk', 1031, 'Document pagination for the list endpoints', {
    author: 'sample-contributor',
    state: 'draft'
  }),
  pullRequest('sample-org', 'sample-docs', 57, 'Add a quickstart for self-hosted runners', {
    author: 'sample-writer'
  })
]

function viewerState(overrides: Partial<ViewerPullRequestList> = {}): ViewerPullRequestList {
  const items = overrides.items ?? reviewRequests
  return {
    requestKey: 'fixture',
    pages: [items],
    currentPage: 0,
    hasMore: false,
    loading: false,
    loadingPage: null,
    failures: [],
    noAccounts: false,
    active: true,
    queryAnchored: true,
    items,
    showPage: () => {},
    loadChecks: () => {},
    ...overrides
  }
}

function List({ viewer }: { viewer: ViewerPullRequestList }): React.JSX.Element {
  const fields = {
    githubViewer: viewer,
    githubMutations: {
      activeGithubTaskKind: 'prs',
      githubWorkItemMutation: {
        run: () => Promise.resolve('confirmed'),
        isIntentPending: () => false,
        softHiddenItemKeys: new Set<string>()
      }
    },
    githubListing: {
      showPRManagementColumns: true,
      githubTaskGridClass: GITHUB_PR_TASK_GRID_CLASS
    },
    githubSearchActions: { applyPRFilterChange: () => {} },
    repoCatalog: { repos: [sampleProject], allWorktrees: [] },
    repoScope: { selectedRepos: [sampleProject] },
    codeHostDetail: { openGitHubDetailPage: () => {} },
    workspaceActions: {
      handleUseWorkItem: () => {},
      handleOpenOrUseGitHubWorkItem: () => {}
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the list and its rows read only these fields; the handlers are never fired in a static fixture.
  const groups = fields as unknown as TaskPageGroups
  return (
    <ConfirmationDialogProvider>
      <div className="flex h-[420px] flex-col bg-background text-foreground">
        <TaskPageGitHubViewerPullRequestList groups={groups} />
      </div>
    </ConfirmationDialogProvider>
  )
}

const failure: ViewerPullRequestFailure = {
  key: 'fixture-ghes',
  host: 'github.sample-corp.example',
  login: 'sample-user',
  message: 'HTTP 401: Bad credentials'
}

export const reviewing = defineFixture({
  width: 1180,
  render: () => <List viewer={viewerState()} />
})

export const reviewingNarrow = defineFixture({
  width: 720,
  render: () => <List viewer={viewerState()} />
})

export const everyoneNotAllowed = defineFixture({
  width: 1180,
  render: () => <List viewer={viewerState({ queryAnchored: false, items: [] })} />
})

export const oneAccountFailed = defineFixture({
  width: 1180,
  render: () => <List viewer={viewerState({ failures: [failure] })} />
})

export const oneAccountFailedNoRows = defineFixture({
  width: 1180,
  render: () => <List viewer={viewerState({ failures: [failure], items: [], pages: [[]] })} />
})

export const empty = defineFixture({
  width: 1180,
  render: () => <List viewer={viewerState({ items: [], pages: [[]] })} />
})
