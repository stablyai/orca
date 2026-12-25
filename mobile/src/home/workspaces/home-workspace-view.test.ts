// The Sessions tab's workspace options live only on this phone, so a save must read back whole.
import { expect, it, vi } from 'vitest'

const storage = new Map<string, string>()
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => storage.get(key) ?? null,
    setItem: async (key: string, value: string) => void storage.set(key, value)
  }
}))

import {
  DEFAULT_HOME_WORKSPACE_VIEW,
  loadHomeWorkspaceView,
  saveHomeWorkspaceView,
  type HomeWorkspaceView
} from './home-workspace-view'

it('reads back every saved option, and defaults when nothing is stored', async () => {
  expect(await loadHomeWorkspaceView()).toEqual(DEFAULT_HOME_WORKSPACE_VIEW)
  const base = DEFAULT_HOME_WORKSPACE_VIEW.view
  const saved: HomeWorkspaceView = {
    view: {
      ...base,
      groupBy: 'none',
      sortBy: 'name',
      filters: {
        ...base.filters,
        filterRepoIds: ['repo-1'],
        hideSleepingWorkspaces: true,
        hideCliCreatedWorkspaces: true
      },
      collapsedGroups: ['repo:repo-1'],
      projectOrderBy: 'recent',
      worktreeCardProperties: ['branch', 'pr'],
      agentActivityDisplayMode: 'full',
      compactWorktreeCards: true
    },
    groupByComputer: true,
    visibleComputerIds: ['host-a']
  }
  await saveHomeWorkspaceView(saved)
  expect(await loadHomeWorkspaceView()).toEqual(saved)
})
