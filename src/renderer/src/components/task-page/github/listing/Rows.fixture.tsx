import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '../../../dismiss/confirmation/confirmation-dialog'
import { RailPage, RailPageScroll } from '@/components/rail-page/RailPage'
import { RailPageToolbar } from '@/components/rail-page/RailPageToolbar'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import type { ProviderCheckSummary } from '../../../../../../shared/github/pull-requests/pull-request-types'
import { parseTaskQuery } from '../../../../../../shared/work-items/task-query'
import { GITHUB_PR_TASK_GRID_CLASS } from '../../task-page-source-context'
import { TaskPageGitHubRows } from './Rows'
import { TaskPageGitHubGroupByMenu } from './GroupByMenu'
import { useTaskPageGitHubPRLanes } from './use-task-page-github-pr-lanes'
import { saveGitHubPRListView } from './github-pr-list-view-storage'
import type { TaskPageGitHubRowGroups } from './task-page-github-row-groups'

// Synthetic data only: invented repo, people and titles.
const VIEWER = 'sample-viewer'
const OPEN_QUERY = parseTaskQuery('is:pr is:open')

const checks = (state: ProviderCheckSummary['state'], total = 6): ProviderCheckSummary => ({
  state,
  total,
  passed: state === 'success' ? total : total - 2,
  failed: state === 'failure' ? 2 : 0,
  pending: state === 'pending' ? 2 : 0,
  neutral: 0
})
const person = (login: string) => ({ login, name: null, avatarUrl: 'data:,' })

let nextNumber = 140
function pr(fields: Partial<GitHubWorkItem> & Pick<GitHubWorkItem, 'title'>): GitHubWorkItem {
  nextNumber -= 1
  return {
    id: `pr:${nextNumber}`,
    type: 'pr',
    number: nextNumber,
    state: 'open',
    url: `https://github.com/sample-org/sample-repo/pull/${nextNumber}`,
    labels: [],
    updatedAt: new Date(Date.now() - (140 - nextNumber) * 2_400_000).toISOString(),
    author: VIEWER,
    authorAvatarUrl: 'data:,',
    mergeable: 'MERGEABLE',
    reviewRequests: [],
    additions: 40 + nextNumber,
    deletions: 12,
    changedFiles: 3,
    repoId: 'fixture-repo',
    ...fields
  }
}

const SAMPLE_PRS: GitHubWorkItem[] = [
  pr({
    title: 'Add retry budget to the sync worker',
    reviewDecision: 'APPROVED',
    checksSummary: checks('success')
  }),
  pr({
    title: 'Show sync errors inline on the settings page',
    author: 'sample-teammate',
    reviewRequests: [person(VIEWER)],
    checksSummary: checks('success')
  }),
  pr({
    title: 'Cache avatar lookups per session',
    reviewDecision: 'CHANGES_REQUESTED',
    reviewRequests: [person('sample-reviewer')],
    checksSummary: checks('success')
  }),
  pr({
    title: 'Draft: rework the import wizard',
    state: 'draft',
    checksSummary: checks('success')
  }),
  pr({
    title: 'Move theme tokens into one file',
    reviewDecision: 'REVIEW_REQUIRED',
    reviewRequests: [person('sample-reviewer')],
    checksSummary: checks('success')
  }),
  pr({
    title: 'Fix keyboard focus in the command palette',
    author: 'sample-contributor',
    reviewRequests: [person(VIEWER)],
    checksSummary: checks('failure')
  }),
  pr({
    title: 'Rename the export menu items',
    mergeable: 'CONFLICTING',
    checksSummary: checks('success')
  }),
  pr({
    title: 'Bump the docs site generator',
    author: 'sample-teammate',
    checksSummary: checks('success')
  }),
  pr({ title: 'Split the large settings form', checksSummary: checks('pending') }),
  pr({
    title: 'Trim unused locale strings',
    reviewDecision: 'APPROVED',
    checksSummary: checks('success', 3)
  })
]

const ROW_GROUPS: Omit<TaskPageGitHubRowGroups, 'githubListing'> = {
  repoCatalog: { repos: [], allWorktrees: [] },
  repoScope: { selectedRepos: [] },
  codeHostDetail: { openGitHubDetailPage: () => {} },
  githubMutations: {
    githubWorkItemMutation: {
      run: async () => 'confirmed',
      isIntentPending: () => false,
      softHiddenItemKeys: new Set()
    }
  },
  workspaceActions: { handleUseWorkItem: () => {}, handleOpenOrUseGitHubWorkItem: () => {} }
}

// GitHub requested a team the viewer is on, not the viewer; the list read marks it.
const TEAM_REQUESTED_PR = pr({
  title: 'Add audit log export to the admin API',
  author: 'sample-contributor',
  reviewDecision: 'REVIEW_REQUIRED',
  reviewTeamRequests: ['sample-org/api-reviewers'],
  viewerTeamReviewRequested: true,
  checksSummary: checks('success')
})

function LaneListFrame({ items = SAMPLE_PRS }: { items?: GitHubWorkItem[] }): React.JSX.Element {
  const lanes = useTaskPageGitHubPRLanes({
    items,
    kind: 'prs',
    query: OPEN_QUERY,
    viewerLogin: VIEWER,
    repos: []
  })
  return (
    <ConfirmationDialogProvider>
      <div className="flex h-[866px]">
        <RailPage>
          <RailPageToolbar
            end={
              <TaskPageGitHubGroupByMenu
                value={lanes.githubPRGroupBy}
                onValueChange={lanes.setGitHubPRGroupBy}
              />
            }
          />
          <RailPageScroll containerGutter className="overflow-auto scrollbar-sleek">
            <TaskPageGitHubRows
              groups={{
                ...ROW_GROUPS,
                githubListing: {
                  filteredWorkItems: items,
                  githubListRows: lanes.githubListRows,
                  toggleGitHubPRLane: lanes.toggleGitHubPRLane,
                  showGitHubTaskSkeletons: false,
                  showPRManagementColumns: true,
                  githubTaskGridClass: GITHUB_PR_TASK_GRID_CLASS,
                  ensurePRChecksLoaded: () => {}
                }
              }}
            />
          </RailPageScroll>
        </RailPage>
      </div>
    </ConfirmationDialogProvider>
  )
}

export const lanes = defineFixture({
  width: 1240,
  setup: () => saveGitHubPRListView({ groupBy: 'lane', collapsedLanes: [] }),
  render: () => <LaneListFrame />
})

export const collapsedLanes = defineFixture({
  width: 1240,
  setup: () => saveGitHubPRListView({ groupBy: 'lane', collapsedLanes: ['draft', 'other'] }),
  render: () => <LaneListFrame />
})

export const narrow = defineFixture({
  width: 620,
  setup: () => saveGitHubPRListView({ groupBy: 'lane', collapsedLanes: ['other'] }),
  render: () => <LaneListFrame />
})

export const ungrouped = defineFixture({
  width: 1240,
  setup: () => saveGitHubPRListView({ groupBy: 'none', collapsedLanes: [] }),
  render: () => <LaneListFrame />
})

export const teamReview = defineFixture({
  width: 1240,
  setup: () =>
    saveGitHubPRListView({
      groupBy: 'lane',
      collapsedLanes: ['ready_to_merge', 'waiting', 'draft', 'other']
    }),
  render: () => <LaneListFrame items={[TEAM_REQUESTED_PR, ...SAMPLE_PRS]} />
})

export const groupByMenu = defineFixture({
  width: 1240,
  setup: () => saveGitHubPRListView({ groupBy: 'lane', collapsedLanes: ['draft', 'other'] }),
  render: () => <LaneListFrame />,
  interact: async (frame) => {
    frame.querySelector<HTMLButtonElement>('button[aria-label^="Group by"]')?.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        button: 0,
        pointerType: 'mouse'
      })
    )
    await new Promise((resolve) => setTimeout(resolve, 120))
  }
})
