import { afterEach, expect, it, vi } from 'vitest'
import { toSshExecutionHostId } from '#shared/execution-host/execution-host'
import { selectAllAgentPaneThreadStoreData } from '@/components/activity/threads/use-agent-pane-thread-store-data'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { createWorkspaceUnreadSelector } from '../../workspace-card/surface/worktree-card-workspace-unread-selector'
import { createPlainTerminalSelector } from './plain-terminal-threads'

const noBots = () => false

afterEach(() => vi.unstubAllGlobals())

// #96500: a missed bell stays missed when its row falls behind the tab's marker.
it.each([undefined, 'ssh-1'])('keeps terminal rows on their tab bell (connection %s)', (ssh) => {
  vi.stubGlobal('window', { api: { worktrees: { updateMeta: async () => {} } } })
  const hostId = ssh ? toSshExecutionHostId(ssh) : 'local'
  const id = `${TEST_REPO.id}::/wt`
  const store = createTestStore()
  store.setState({
    repos: [{ ...TEST_REPO, connectionId: ssh ?? null }],
    worktreesByRepo: { [TEST_REPO.id]: [makeWorktree({ id, repoId: TEST_REPO.id, hostId })] },
    tabsByWorktree: { [id]: ['a', 'b'].map((tab) => makeTab({ id: tab, worktreeId: id })) }
  })
  const select = createPlainTerminalSelector({ cardsShown: false, listsTerminals: true })
  const read = () => {
    const state = store.getState()
    const data = selectAllAgentPaneThreadStoreData(state)
    return select(data, noBots, 'Terminal', state.unreadTerminalTabs).rows
  }
  const unread = () => read().map((row) => [row.tab.id, row.unread])
  const cardUnread = () => {
    const state = store.getState()
    const [worktree] = state.worktreesByRepo[TEST_REPO.id]
    return createWorkspaceUnreadSelector(worktree, [])(state)
  }
  const ring = (tabId: string) =>
    store.getState().markTerminalBell({ worktreeId: id, tabId, paneKey: `${tabId}:leaf` })

  expect(unread()).toEqual([
    ['a', false],
    ['b', false]
  ])
  const other = `${TEST_REPO.id}::/other`
  const own = store.getState().tabsByWorktree
  ring('a')
  expect(cardUnread()).toBe(true)
  expect(unread()).toEqual([
    ['a', true],
    ['b', false]
  ])

  // The marker survives a rebuild, and another workspace's agent tab leaves the rows alone.
  const agent = makeTab({ id: 'agent', worktreeId: other, launchAgent: 'codex' })
  store.setState({ tabsByWorktree: { ...own, [other]: [agent] } })
  const rows = read()
  expect(rows[0].unread).toBe(true)
  ring('agent')
  expect(store.getState().unreadTerminalTabs).toHaveProperty('agent')
  expect(read()).toBe(rows)

  store
    .getState()
    .readOnScreenAttention(
      { workspaceIds: [id], targets: [{ worktreeId: id, tabId: 'a' }] },
      { screenArrived: false, markersRead: true }
    )
  expect(cardUnread()).toBe(false)
  expect(unread()).toEqual([
    ['a', false],
    ['b', false]
  ])
})
