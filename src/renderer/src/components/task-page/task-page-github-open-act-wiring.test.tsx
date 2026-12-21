// @vitest-environment happy-dom
// An open act travels store → Tasks content → item dialog, and only the opened item spends it (E9).
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  GitHubWorkItem,
  GitHubWorkItemDetails
} from '../../../../shared/github/work-items/work-item-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { applyWorktreeNavViewEntry } from '@/lib/workspace/activation/worktree-nav-view-history-replay'
import { workItemDetailsCache } from '@/components/github-item-dialog/load-item-details/work-item-details-cache'
import type * as FetchSettle from '@/components/github-item-dialog/load-item-details/work-item-details-fetch-settle'
import { useTaskPageGitHubDetail } from './github/use-task-page-github-detail'
import { TaskPageContent } from './Content'
import { nextGitHubItemOpenAct } from '@/lib/work-items/github/github-item-open-act'
import { toSshExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'

const loadDetails = vi.hoisted(() =>
  vi.fn<
    (args: {
      item: { number: number; repoHostId?: string }
      wakeWslDistro?: boolean
    }) => Promise<GitHubWorkItemDetails | null>
  >()
)
vi.mock(
  '@/components/github-item-dialog/load-item-details/work-item-details-fetch-settle',
  async (importOriginal) => ({
    ...(await importOriginal<typeof FetchSettle>()),
    loadOrdinaryWorkItemDetails: loadDetails
  })
)

// The list shows only before an item opens; this test is about the item dialogs.
vi.mock('./github/listing/List', () => ({ TaskPageGitHubList: () => null }))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

// Why: side reads go through window.api; they stay pending and on* subscriptions return an unsubscribe.
function pendingBridge(): unknown {
  return new Proxy(() => {}, {
    get: (_target, key) =>
      typeof key === 'string' && /^on[A-Z]/.test(key) ? () => () => {} : pendingBridge(),
    apply: () => new Promise<never>(() => {})
  })
}

// Synthetic data only.
const repo: Repo = {
  id: 'fixture-repo',
  path: '/fixture/sample-repo',
  displayName: 'sample-repo',
  badgeColor: 'blue',
  addedAt: 0,
  kind: 'git'
}
// The same repo id on an SSH host; unstamped items resolve to the local row listed last.
const twinRepo: Repo = { ...repo, path: '/twin/sample-repo', executionHostId: 'ssh:twin' }
const itemFor = (type: 'issue' | 'pr', number: number): GitHubWorkItem => ({
  id: `fixture-${type}-${number}`,
  type,
  number,
  title: `Sample ${number}`,
  state: 'open',
  url: `https://github.com/sample-org/sample-repo/${type === 'pr' ? 'pull' : 'issues'}/${number}`,
  labels: [],
  updatedAt: '2026-01-05T09:00:00Z',
  author: 'sample-author',
  repoId: repo.id
})

const noop = (): void => {}
function Harness(): React.JSX.Element | null {
  const pageData = useAppStoreKey('taskPageData')
  const detail = useTaskPageGitHubDetail({
    pageData,
    openTaskPage: noop,
    repos: [twinRepo, repo],
    selectedRepos: [repo],
    primaryRepo: repo,
    setGithubMode: noop,
    gitlabDialogItem: null,
    appliedTaskSearch: '',
    githubPerRepoPageLimit: 50,
    githubResumeContextKey: 'fixture',
    pages: [],
    currentPage: 0,
    currentPageRef: { current: 0 },
    githubListScrollRef: { current: null },
    githubListScrollTopRef: { current: 0 },
    pendingGithubScrollRestoreRef: { current: null },
    githubListRestoreWriteRef: { current: null },
    taskListPositionRef: { current: null }
  })
  const model = Object.assign(detail, {
    taskSource: 'github',
    githubMode: 'items',
    repoSelection: new Set([repo.id]),
    accountBackedTaskSourceHostId: null,
    handleDialogReviewRequestsChange: noop,
    closeTaskDetailPage: noop,
    handleUseWorkItem: noop
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the GitHub detail branch reads only the fields above.
  return <TaskPageContent model={model as never} />
}

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(async () => {
  workItemDetailsCache.clear()
  loadDetails.mockReset()
  loadDetails.mockRejectedValue(new Error("WSL distro 'Ubuntu' is not running."))
  vi.stubGlobal('api', pendingBridge())
  useAppStore.setState({ taskPageData: {}, githubTaskDrawerWorkItem: null })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () =>
    root.render(
      <ConfirmationDialogProvider>
        <TooltipProvider>
          <Harness />
        </TooltipProvider>
      </ConfirmationDialogProvider>
    )
  )
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

const reads = () => loadDetails.mock.calls.map(([args]) => [args.item.number, args.wakeWslDistro])
const replay = (workItem: GitHubWorkItem) =>
  act(async () =>
    applyWorktreeNavViewEntry({
      kind: 'task-detail',
      source: 'github',
      workItem,
      sourceContext: null
    })
  )

it('wakes the issue opened over a refused one, and not the one it replaces', async () => {
  await replay(itemFor('issue', 7))
  await replay(itemFor('issue', 8))
  expect(reads()[0]).toEqual([7, true])
  expect(reads().slice(1)).not.toContainEqual([7, true])
  expect(reads().filter(([number]) => number === 8)).toEqual([[8, true]])
})

it('does not wake the refused issue when a pull request opens over it', async () => {
  await act(async () =>
    useAppStore.getState().openTaskPage({ openGitHubWorkItem: itemFor('issue', 7) })
  )
  await act(async () =>
    useAppStore.getState().openTaskPage({ openGitHubWorkItem: itemFor('pr', 9) })
  )
  expect(reads()[0]).toEqual([7, true])
  expect(reads().slice(1)).not.toContainEqual([7, true])
})

it.each([
  ['the same number in another repo', { repoId: 'other-repo' }],
  ['a pull request with the same number', { type: 'pr' }],
  ['a same-id twin on another host', { repoHostId: toSshExecutionHostId('twin') }]
] as const)('leaves the act for %s to that item', async (_label, other) => {
  const shown = itemFor('issue', 7)
  await replay(shown)
  // The new act lands a commit before its item replaces the shown one.
  await act(async () =>
    useAppStore.setState((state) => ({
      taskPageData: {
        ...state.taskPageData,
        openGitHubOpenAct: { ...nextGitHubItemOpenAct(shown), ...other }
      }
    }))
  )
  expect(reads()[0]).toEqual([7, true])
  expect(reads().slice(1)).not.toContainEqual([7, true])
})

it('wakes a same-id twin on another host opened over the refused local one', async () => {
  const local = itemFor('issue', 7)
  const twin: GitHubWorkItem = { ...local, repoHostId: toSshExecutionHostId('twin') }
  await act(async () => useAppStore.getState().openTaskPage({ openGitHubWorkItem: local }))
  await act(async () => useAppStore.getState().openTaskPage({ openGitHubWorkItem: twin }))
  const byHost = loadDetails.mock.calls.map(([args]) => [
    args.item.repoHostId ?? 'local',
    args.wakeWslDistro
  ])
  expect(byHost[0]).toEqual(['local', true])
  expect(byHost.slice(1)).not.toContainEqual(['local', true])
  expect(byHost.filter(([host]) => host === twin.repoHostId)).toEqual([[twin.repoHostId, true]])
})
