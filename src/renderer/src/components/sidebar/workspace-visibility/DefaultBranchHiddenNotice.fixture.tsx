import { defineFixture } from '../../../component-fixtures/component-fixture'
import { DefaultBranchHiddenNotice } from './DefaultBranchHiddenNotice'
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
    <div className="bg-worktree-sidebar py-2">
      <DefaultBranchHiddenNotice />
    </div>
  )
})

export const narrow = defineFixture({ ...hidden, width: 200 })

export const longBranch = defineFixture({
  width: 200,
  store: baseStore(`refs/heads/${LONG_DEFAULT_BRANCH}`),
  render: () => (
    <div className="bg-worktree-sidebar py-2">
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

export const afterShowNarrow = defineFixture({ ...afterShow, width: 200 })

const MANY_WORKTREES = Array.from({ length: 22 }, (_, i) => `feature/worktree-${i + 1}`)

function SidebarAlignmentPreview(): React.JSX.Element {
  return (
    <aside className="flex h-[320px] flex-col bg-worktree-sidebar text-worktree-sidebar-foreground">
      <DefaultBranchHiddenNotice />
      <div
        role="listbox"
        aria-label="Workspaces list"
        className="worktree-sidebar-scrollbar min-h-0 flex-1 overflow-y-auto pb-2"
      >
        <div
          className="flex h-7 w-full items-center gap-1.5 pr-2 text-2xs font-medium text-muted-foreground"
          style={{ paddingLeft: 10 }}
        >
          <span className="inline-block size-3.5 shrink-0" aria-hidden="true" />
          <span data-testid="pinned-title">Pinned</span>
        </div>
        {MANY_WORKTREES.map((name, idx) => (
          <button
            key={name}
            type="button"
            className="mx-1 flex h-8 w-[calc(100%-8px)] items-center gap-2 rounded-md pl-[26px] pr-2 text-left text-xs hover:bg-worktree-sidebar-accent"
          >
            <span
              data-testid={idx === 0 ? 'first-avatar' : undefined}
              className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm bg-muted text-3xs font-semibold"
            >
              P
            </span>
            <span className="min-w-0 flex-1 truncate">{name}</span>
          </button>
        ))}
      </div>
    </aside>
  )
}

export const sidebarAlignment = defineFixture({
  width: 280,
  store: baseStore('refs/heads/main'),
  render: () => <SidebarAlignmentPreview />
})

export const sidebarAlignmentNarrow = defineFixture({ ...sidebarAlignment, width: 200 })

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
