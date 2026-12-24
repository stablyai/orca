import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeUnifiedTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { buildWorkspaceSessionPayload } from './workspace-session'

const WORKTREE = 'repo::/wt'

afterEach(() => useAppStore.setState(useAppStore.getInitialState(), true))

it('saves the title the tab bar shows, not the older one in the store row', () => {
  useAppStore.setState({
    tabsByWorktree: {
      [WORKTREE]: [makeTab({ id: 'shell', worktreeId: WORKTREE, title: 'deploy api' })]
    },
    unifiedTabsByWorktree: {
      [WORKTREE]: [
        makeUnifiedTab({
          id: 'unified',
          entityId: 'shell',
          groupId: 'g',
          worktreeId: WORKTREE,
          label: 'deploy api'
        })
      ]
    },
    groupsByWorktree: {
      [WORKTREE]: [{ id: 'g', worktreeId: WORKTREE, activeTabId: 'unified', tabOrder: ['unified'] }]
    }
  })
  useAppStore.getState().updateTabTitle('shell', 'deploy web')

  const saved = buildWorkspaceSessionPayload(useAppStore.getState(), { shownTitles: true })

  expect(saved.tabsByWorktree[WORKTREE]?.[0]?.title).toBe('deploy web')
  expect(saved.unifiedTabs?.[WORKTREE]?.[0]?.label).toBe('deploy web')
})
