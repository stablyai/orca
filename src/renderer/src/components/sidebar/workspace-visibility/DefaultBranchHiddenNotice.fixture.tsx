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

// The notice needs a main checkout the hide removes, so the project also has a feature workspace.
const worktreesByRepo = {
  [repo.id]: [
    makeWorktree({
      id: 'project::/main',
      repoId: repo.id,
      branch: 'refs/heads/main',
      isMainWorktree: true
    }),
    makeWorktree({ id: 'project::/feature', repoId: repo.id, branch: 'refs/heads/feature' })
  ]
}

export const hidden = defineFixture({
  width: 280,
  store: {
    repos: [repo],
    worktreesByRepo,
    persistedUIReady: true,
    hideDefaultBranchWorkspace: true,
    defaultBranchHiddenNoticeSeen: false
  },
  render: () => (
    <div className="bg-worktree-sidebar py-2">
      <DefaultBranchHiddenNotice />
    </div>
  )
})

export const narrow = defineFixture({ ...hidden, width: 200 })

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
