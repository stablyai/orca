import { expect, it } from 'vitest'
import { NO_HIDDEN_PROJECTS } from '../../../../src/shared/project/catalog/hidden-projects'
import { NO_WORKTREE_HOST_CONTEXT } from '../../worktree/row-presentation/worktree-host-context-labels'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { INITIAL_MOBILE_VIEW } from '../../worktree/workspace-list/workspace-view-settings'
import { buildPreFeedSections } from './host-sidebar-feed-sections'

const DAY = 86_400_000
const NOW = 100 * DAY

function row(worktreeId: string, lastActivityAt: number): Worktree {
  return {
    worktreeId,
    repoId: 'hogwarts',
    repo: 'hogwarts',
    branch: worktreeId,
    displayName: worktreeId,
    path: `/hogwarts/${worktreeId}`,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unread: false,
    isPinned: false,
    linkedPR: null,
    isMainWorktree: false,
    lastActivityAt
  }
}

it("hides inactive rows by the list's clock but keeps this phone's last-opened one", () => {
  const view = {
    ...INITIAL_MOBILE_VIEW,
    filters: { ...INITIAL_MOBILE_VIEW.filters, hideInactiveWorkspaces: true }
  }

  const sections = buildPreFeedSections({
    rows: [
      row('gryffindor', NOW - 8 * DAY),
      row('slytherin', NOW - 8 * DAY),
      row('ravenclaw', NOW - DAY)
    ],
    hostContextOf: NO_WORKTREE_HOST_CONTEXT,
    view,
    search: '',
    repoHostIdByRepoId: new Map(),
    lastVisited: { worktreeId: 'slytherin' },
    hiddenProjects: NO_HIDDEN_PROJECTS,
    inactiveWorkspaceNow: NOW
  })

  expect(sections.flatMap((section) => section.data.map((item) => item.row.worktreeId))).toEqual([
    'slytherin',
    'ravenclaw'
  ])
})
