// GitHub task rows: the start button splits into Start and a menu that offers a workspace or a chat.
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import { GITHUB_PR_TASK_GRID_CLASS, GITHUB_TASK_GRID_CLASS } from '../../task-page-source-context'
import type { TaskPageComposerActionsModel } from '../../use-task-page-composer-actions'
import { TaskPageGitHubRows } from './Rows'

const base: Pick<GitHubWorkItem, 'state' | 'labels' | 'updatedAt' | 'author' | 'repoId'> = {
  state: 'open',
  labels: ['bug'],
  updatedAt: '2026-12-01T09:00:00Z',
  author: 'octocat',
  repoId: 'fixture-repo'
}

const issue: GitHubWorkItem = {
  ...base,
  id: 'issue-42',
  type: 'issue',
  number: 42,
  title: 'Fix the flaky retry test',
  url: 'https://github.com/example/repo/issues/42'
}

const pr: GitHubWorkItem = {
  ...base,
  id: 'pr-43',
  type: 'pr',
  number: 43,
  title: 'Retry the sync after a timeout',
  url: 'https://github.com/example/repo/pull/43'
}

function Rows({ item, prColumns }: { item: GitHubWorkItem; prColumns: boolean }) {
  const fields = {
    repos: [],
    allWorktrees: [],
    selectedRepos: [],
    openGitHubDetailPage: () => {},
    githubWorkItemMutation: { isIntentPending: () => false },
    filteredWorkItems: [item],
    showGitHubTaskSkeletons: false,
    showPRManagementColumns: prColumns,
    githubTaskGridClass: prColumns ? GITHUB_PR_TASK_GRID_CLASS : GITHUB_TASK_GRID_CLASS,
    ensurePRChecksLoaded: () => {},
    handleUseWorkItem: () => {},
    handleOpenOrUseGitHubWorkItem: () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rows read only these fields; the rest of the model is event wiring this static fixture never fires.
  const model = fields as unknown as TaskPageComposerActionsModel
  return (
    <div className="h-56 bg-background">
      <ConfirmationDialogProvider>
        <TaskPageGitHubRows model={model} />
      </ConfirmationDialogProvider>
    </div>
  )
}

// The start menu's chevron is the last menu trigger in the row.
function openMenu(frame: HTMLElement): void {
  const triggers = frame.querySelectorAll<HTMLElement>('[aria-haspopup="menu"]')
  const trigger = Array.from(triggers).at(-1)
  trigger?.focus()
  trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
}

export const issueRow = defineFixture({
  width: 980,
  store: { activeWorktreeId: 'fixture-workspace' },
  render: () => <Rows item={issue} prColumns={false} />
})

export const issueRowMenuOpen = defineFixture({
  width: 980,
  store: { activeWorktreeId: 'fixture-workspace' },
  render: () => <Rows item={issue} prColumns={false} />,
  interact: openMenu
})

export const prRowMenuOpen = defineFixture({
  width: 1180,
  store: { activeWorktreeId: 'fixture-workspace' },
  render: () => <Rows item={pr} prColumns />,
  interact: openMenu
})
