import { defineFixture } from '../../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import PullRequestPage from './surface'
import { workItemDetailsCache } from '../../github-item-dialog/load-item-details/work-item-details-cache'
import type {
  GitHubWorkItem,
  GitHubWorkItemDetails
} from '../../../../../shared/github/work-items/work-item-types'
import type { GitHubPRFile } from '../../../../../shared/github/pull-requests/pull-request-types'
import type { PRCheckDetail } from '../../../../../shared/github/checks/check-types'
import {
  resolvePullRequestRepo,
  type ItemDialogTab
} from '@/components/github/github-work-item-identity'
import {
  addPendingReviewComment,
  clearPendingReview,
  pendingReviewKey,
  setPendingReviewSummary
} from '../review/pending-review-store'

// Synthetic data only: invented repo, authors, branches and link.
const baseItem: GitHubWorkItem = {
  id: 'fixture-pr-48',
  type: 'pr',
  number: 48,
  title: 'Add status chips to the sidebar cards',
  state: 'open',
  url: 'https://github.com/sample-org/sample-repo/pull/48',
  labels: [],
  updatedAt: '2026-01-05T09:00:00Z',
  author: 'sample-author',
  authorAvatarUrl: 'data:,',
  branchName: 'feature/status-chips',
  baseRefName: 'main',
  headSha: 'a41c9e2',
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'CLEAN',
  checksSummary: { state: 'success', total: 3, passed: 3, failed: 0, pending: 0, neutral: 0 },
  repoId: 'fixture-repo'
}

const sampleFiles: GitHubPRFile[] = [
  {
    path: 'src/sidebar/card-status.tsx',
    status: 'modified',
    additions: 48,
    deletions: 6,
    isBinary: false
  },
  {
    path: 'src/sidebar/card-state.ts',
    status: 'modified',
    additions: 12,
    deletions: 30,
    isBinary: false,
    viewerViewedState: 'VIEWED'
  },
  {
    path: 'src/shared/chip-types.ts',
    status: 'added',
    additions: 3,
    deletions: 0,
    isBinary: false
  },
  {
    path: 'resources/icons/status-chip.png',
    status: 'added',
    additions: 0,
    deletions: 0,
    isBinary: true
  }
]

const FAILING_VIEWED_PATH = 'src/sidebar/card-status.tsx'

const check = (name: string, conclusion: PRCheckDetail['conclusion']): PRCheckDetail => ({
  name,
  status: 'completed',
  conclusion,
  url: null
})
const passingChecks = [
  check('Lint', 'success'),
  check('Typecheck', 'success'),
  check('Unit tests', 'success')
]

type Scenario = {
  item?: Partial<GitHubWorkItem>
  files?: GitHubPRFile[]
  checks?: PRCheckDetail[]
  filesUnavailable?: boolean
  reviewInProgress?: boolean
}

function seedPendingReview(item: GitHubWorkItem, enabled: boolean): void {
  const key = pendingReviewKey({
    repoId: 'fixture-repo',
    prRepo: resolvePullRequestRepo(item),
    prNumber: item.number
  })
  clearPendingReview(key)
  if (!enabled) {
    return
  }
  addPendingReviewComment(
    key,
    {
      path: 'src/shared/chip-types.ts',
      line: 2,
      body: 'Could the icon come from the same lookup as the label?',
      snippet: {
        startLine: 1,
        lines: ['const label = getStateLabel(item)', 'const Icon = getStateIcon(item)']
      }
    },
    'a41c9e2'
  )
  addPendingReviewComment(
    key,
    {
      path: 'src/sidebar/card-status.tsx',
      line: 1,
      body: 'Nice, this reads much better than the raw state.',
      snippet: { startLine: 1, lines: ['const label = getStateLabel(item)'] }
    },
    'a41c9e2'
  )
  setPendingReviewSummary(key, 'Looks good overall, two small notes.')
}

function seedGitHub(scenario: Scenario): () => void {
  return () => {
    workItemDetailsCache.clear()
    const item = { ...baseItem, ...scenario.item }
    seedPendingReview(item, scenario.reviewInProgress === true)
    const { repoId: _repoId, ...detailsItem } = item
    const details: GitHubWorkItemDetails = {
      item: detailsItem,
      body: 'Adds a state chip to each sidebar card.',
      comments: [],
      headSha: 'a41c9e2',
      baseSha: '31ff0a8',
      pullRequestId: 'fixture-pr-node',
      checks: scenario.checks ?? passingChecks,
      files: scenario.files ?? sampleFiles,
      filesUnavailable: scenario.filesUnavailable,
      participants: []
    }
    const gh = window.api.gh
    const stubbed = Object.fromEntries(
      Object.entries(gh).map(([name, value]) => {
        if (typeof value !== 'function' || /^on[A-Z]/.test(name)) {
          return [name, value]
        }
        if (name === 'workItemDetails') {
          return [name, () => Promise.resolve(details)]
        }
        if (name === 'workItem') {
          return [name, () => Promise.resolve(item)]
        }
        if (name === 'setPRFileViewed') {
          // Why: one file's write fails, and every write takes a moment, so in-flight states can be exercised.
          return [
            name,
            (args: { path: string }) =>
              new Promise((resolve) =>
                setTimeout(() => resolve(args.path !== FAILING_VIEWED_PATH), 400)
              )
          ]
        }
        if (name === 'prFileContents') {
          return [
            name,
            () =>
              Promise.resolve({
                original: 'const label = item.state\n',
                modified: 'const label = getStateLabel(item)\nconst Icon = getStateIcon(item)\n',
                originalIsBinary: false,
                modifiedIsBinary: false
              })
          ]
        }
        return [name, () => new Promise(() => {})]
      })
    )
    Reflect.set(window.api, 'gh', stubbed)
  }
}

function Page({
  scenario,
  tab = 'files',
  repoPath = '/fixture/sample-repo',
  height = 'h-[560px]'
}: {
  scenario: Scenario
  tab?: ItemDialogTab
  repoPath?: string | null
  height?: string
}): React.JSX.Element {
  return (
    <ConfirmationDialogProvider>
      <div className={`${height} bg-background text-foreground`}>
        <PullRequestPage
          workItem={{ ...baseItem, ...scenario.item }}
          repoPath={repoPath}
          repoId="fixture-repo"
          initialTab={tab}
          onUse={() => {}}
          onClose={() => {}}
        />
      </div>
    </ConfirmationDialogProvider>
  )
}

const scenarios = {
  open: {},
  long: {
    item: {
      title:
        'Refactor terminal pane lifecycle so parked terminals restore scrollback after remote reconnect without double-writing the buffer',
      branchName: 'feature/terminal-pane-lifecycle-restore-scrollback-after-remote-reconnect',
      author: 'sample-author-with-a-very-long-login-name'
    }
  },
  draft: { item: { state: 'draft' } },
  failing: {
    item: {
      checksSummary: { state: 'failure', total: 3, passed: 1, failed: 2, pending: 0, neutral: 0 }
    },
    checks: [check('Lint', 'success'), check('Unit tests', 'failure'), check('Build', 'failure')]
  },
  conflict: { item: { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' } },
  merged: { item: { state: 'merged' } },
  closed: { item: { state: 'closed' } },
  huge: {
    files: Array.from({ length: 842 }, (_, index) => ({
      path: `src/store/slice-${index}.ts`,
      status: 'modified' as const,
      additions: 20,
      deletions: 10,
      isBinary: false
    }))
  },
  reviewInProgress: { reviewInProgress: true },
  loadFailure: { files: [], filesUnavailable: true },
  empty: { files: [] }
} satisfies Record<string, Scenario>

function at(width: number, scenario: Scenario, tab?: ItemDialogTab, repoPath?: string | null) {
  return defineFixture({
    width,
    setup: seedGitHub(scenario),
    render: () => <Page scenario={scenario} tab={tab} repoPath={repoPath} />
  })
}

export const openWide = at(900, scenarios.open)
// Why: taller, and given time for the diff rows to grow around the pending comment cards.
export const reviewInProgressWide = defineFixture({
  width: 900,
  setup: seedGitHub(scenarios.reviewInProgress),
  render: () => <Page scenario={scenarios.reviewInProgress} height="h-[760px]" />,
  interact: () => new Promise((resolve) => setTimeout(resolve, 1500))
})
export const openNarrow = at(420, scenarios.open)
export const longWide = at(900, scenarios.long)
export const longNarrow = at(420, scenarios.long)
export const draftNarrow = at(420, scenarios.draft)
export const failingWide = at(900, scenarios.failing)
export const failingNarrow = at(420, scenarios.failing)
export const conflictWide = at(900, scenarios.conflict)
export const noLocalRepoWide = at(900, scenarios.open, 'files', null)
export const mergedWide = at(900, scenarios.merged)
export const closedWide = at(900, scenarios.closed)
export const hugeWide = at(900, scenarios.huge)
export const loadFailureWide = at(900, scenarios.loadFailure)
export const emptyNarrow = at(420, scenarios.empty)
export const conversationWide = at(900, scenarios.open, 'conversation')
export const checksFailingWide = at(900, scenarios.failing, 'checks')
export const checksFailingNarrow = at(420, scenarios.failing, 'checks')
export const noLocalRepoNarrow = at(420, scenarios.open, 'files', null)
export const openXL = at(1600, scenarios.open)
export const longXL = at(1600, scenarios.long)
export const failingXL = at(1600, scenarios.failing)
