import { defineFixture } from '../../../component-fixtures/component-fixture'
import { DefaultBranchHiddenNotice } from './DefaultBranchHiddenNotice'
import { PROJECTS_LIST_BOTTOM_INSET_VAR } from './projects-list-bottom-inset'
import SidebarWorkspaceOptionsMenu from '../worktree-list/controls/SidebarWorkspaceOptionsMenu'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'

const repo = {
  id: 'project',
  path: '/home/project',
  displayName: 'Project',
  badgeColor: 'auto',
  addedAt: 1
}

const LONG_DEFAULT_BRANCH = 'release/2026-q4-platform-stabilization-0'

// The notice needs a main checkout the hide removes, so the project also has a feature workspace.
const makeWorktrees = (defaultBranch: string) => ({
  [repo.id]: [
    makeWorktree({
      id: 'project::/main',
      repoId: repo.id,
      branch: defaultBranch,
      isMainWorktree: true
    }),
    makeWorktree({ id: 'project::/feature', repoId: repo.id, branch: 'refs/heads/feature' })
  ]
})

const baseStore = (defaultBranch: string) => ({
  repos: [repo],
  worktreesByRepo: makeWorktrees(defaultBranch),
  persistedUIReady: true,
  hideDefaultBranchWorkspace: true,
  defaultBranchHiddenNoticeSeen: false
})

export const hidden = defineFixture({
  width: 280,
  store: baseStore('refs/heads/main'),
  render: () => (
    <div className="relative h-16 bg-worktree-sidebar">
      <DefaultBranchHiddenNotice />
    </div>
  )
})

export const narrow = defineFixture({ ...hidden, width: 220 })

export const longBranch = defineFixture({
  width: 220,
  store: baseStore(`refs/heads/${LONG_DEFAULT_BRANCH}`),
  render: () => (
    <div className="relative h-16 bg-worktree-sidebar">
      <DefaultBranchHiddenNotice />
    </div>
  )
})

export const longBranchWide = defineFixture({ ...longBranch, width: 280 })

export const afterShow = defineFixture({
  ...hidden,
  interact: async (frame) => {
    const btn = frame.querySelector<HTMLButtonElement>('button')
    btn?.click()
  }
})

export const afterShowNarrow = defineFixture({ ...afterShow, width: 220 })

const MANY_WORKTREES = Array.from({ length: 22 }, (_, i) => `feature/worktree-${i + 1}`)

function SidebarAlignmentPreview(): React.JSX.Element {
  return (
    <aside className="flex h-[320px] flex-col bg-worktree-sidebar text-worktree-sidebar-foreground">
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          role="listbox"
          aria-label="Workspaces list"
          className="worktree-sidebar-scrollbar min-h-0 flex-1 overflow-y-auto"
        >
          {MANY_WORKTREES.map((name) => (
            <button
              key={name}
              type="button"
              className="mx-1 flex h-8 w-[calc(100%-8px)] items-center gap-2 rounded-md pl-[26px] pr-2 text-left text-xs hover:bg-worktree-sidebar-accent"
            >
              <span className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm bg-muted text-3xs font-semibold">
                P
              </span>
              <span className="min-w-0 flex-1 truncate">{name}</span>
            </button>
          ))}
          <div
            aria-hidden="true"
            style={{ height: `var(${PROJECTS_LIST_BOTTOM_INSET_VAR}, 0px)` }}
          />
        </div>
        <DefaultBranchHiddenNotice />
      </div>
      <div className="h-9 shrink-0 border-t border-worktree-sidebar-border" />
    </aside>
  )
}

export const overList = defineFixture({
  width: 280,
  store: baseStore('refs/heads/main'),
  render: () => <SidebarAlignmentPreview />
})

export const overListNarrow = defineFixture({ ...overList, width: 220 })

/** Scrolled to the end: the last row sits above the toast instead of under it. */
export const overListScrolledToEnd = defineFixture({
  ...overList,
  interact: async (frame) => {
    await new Promise((resolve) => setTimeout(resolve, 50))
    const list = frame.querySelector<HTMLElement>('[role="listbox"]')
    list?.scrollTo({ top: list.scrollHeight })
  }
})

export const shownHint = defineFixture({
  width: 280,
  store: {
    hideDefaultBranchWorkspace: false,
    workspaceOptionsHint: 'default-branch-shown'
  },
  render: () => (
    <div className="flex h-28 items-start justify-end bg-worktree-sidebar p-2">
      <SidebarWorkspaceOptionsMenu />
    </div>
  )
})
