import { expect, it } from 'vitest'
import {
  selectHighlightedSidebarWorkspaceId,
  type HighlightedSidebarWorkspaceState
} from './highlighted-sidebar-workspace'

const base = {
  activeView: 'terminal',
  agentDashboardDrawerOpen: false,
  activeWorkspaceKey: 'worktree:wt-1',
  activeWorktreeId: 'legacy-wt'
} satisfies HighlightedSidebarWorkspaceState

it('yields no highlighted workspace while a full-page view or the dashboard drawer is open', () => {
  expect(selectHighlightedSidebarWorkspaceId(base)).toBe('wt-1')
  expect(selectHighlightedSidebarWorkspaceId({ ...base, activeView: 'tasks' })).toBeNull()
  expect(selectHighlightedSidebarWorkspaceId({ ...base, activeView: 'activity' })).toBeNull()
  expect(
    selectHighlightedSidebarWorkspaceId({ ...base, agentDashboardDrawerOpen: true })
  ).toBeNull()
  expect(
    selectHighlightedSidebarWorkspaceId({
      ...base,
      activeWorkspaceKey: null
    })
  ).toBe('legacy-wt')
  expect(selectHighlightedSidebarWorkspaceId({ ...base, activeWorkspaceKey: 'folder:f-1' })).toBe(
    'folder:f-1'
  )
})
