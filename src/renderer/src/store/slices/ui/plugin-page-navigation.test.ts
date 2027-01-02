import { afterEach, describe, expect, it } from 'vitest'
import { selectPersistedActiveView } from '@/app-shell/startup/active-view-persist'
import { returnToTerminalView } from '@/components/app-rail/app-rail-navigation'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import type { AppState } from '@/store/types'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { composeWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { makeWorktree } from '../worktrees/worktree.test-fixture'
import { leaveStartPage, openStartPage, showStartPage } from './start-page-state'
import {
  canGoBackWorktreeHistory,
  canGoForwardWorktreeHistory,
  setWorktreeNavViewActivator,
  viewOfHistoryEntry,
  type WorktreeNavHistoryPluginPageEntry
} from './workspace-navigation-history'

const page = (id: string): WorktreeNavHistoryPluginPageEntry => ({
  kind: 'plugin-page',
  tabKey: `plugin:sample.${id}/main`,
  title: id,
  pluginName: id
})

function storeWith(state: Partial<AppState>) {
  const store = createTestStore()
  store.setState({ activeView: 'plugins', ...state })
  setWorktreeNavViewActivator((entry) => store.setState({ activeView: viewOfHistoryEntry(entry) }))
  return store
}

const [WT_A, WT_B] = ['repo1::/tmp/wt-a', 'repo1::/tmp/wt-b']
const twoWorktrees = () => ({
  repo1: [makeWorktree({ id: WT_A, repoId: 'repo1' }), makeWorktree({ id: WT_B, repoId: 'repo1' })]
})

const place = (state: AppState) => [state.activeView, state.worktreeNavHistoryIndex]

describe('leaving a plugin page', () => {
  afterEach(() => setWorktreeNavViewActivator(null))

  it('shows the entry history lands on, not the view a later visit came from', () => {
    const store = storeWith({
      worktreeNavHistory: ['tasks', page('a'), 'artifacts', page('b')],
      worktreeNavHistoryIndex: 3,
      previousViewBeforePlugins: 'artifacts'
    })
    store.getState().goBackWorktree()
    store.getState().goBackWorktree()
    expect(place(store.getState())).toEqual(['plugins', 1])
    store.getState().closePluginsPage()
    expect(place(store.getState())).toEqual(['tasks', 0])
  })

  it('never closes back and forth between Mobile and a page', () => {
    const store = storeWith({
      worktreeNavHistory: [page('a')],
      worktreeNavHistoryIndex: 0,
      previousViewBeforePlugins: 'mobile',
      previousViewBeforeMobile: 'plugins'
    })
    store.getState().closePluginsPage()
    expect(store.getState().activeView).toBe('terminal')
  })

  it('returns to Mobile when a page was opened over it, then to the workspace', () => {
    const id = 'repo1::/tmp/wt'
    const store = storeWith({
      activeView: 'terminal',
      worktreesByRepo: { repo1: [makeWorktree({ id, repoId: 'repo1' })] },
      worktreeNavHistory: [id],
      worktreeNavHistoryIndex: 0
    })
    store.getState().openMobilePage()
    store.getState().recordViewVisit(page('a'))
    store.setState({ activeView: 'plugins', previousViewBeforePlugins: 'mobile' })
    store.getState().closePluginsPage()
    expect(place(store.getState())).toEqual(['mobile', 0])
    store.getState().closeMobilePage()
    expect(place(store.getState())).toEqual(['terminal', 0])
  })

  it('ends at the workspace when nothing is behind the page', () => {
    const store = storeWith({
      worktreeNavHistory: [page('a'), 'tasks'],
      worktreeNavHistoryIndex: 0,
      previousViewBeforePlugins: 'tasks',
      previousViewBeforeTasks: 'plugins'
    })
    store.getState().closePluginsPage()
    expect(place(store.getState())).toEqual(['terminal', 0])
  })

  it('returns to a reopened view that history never recorded', () => {
    const store = storeWith({
      worktreeNavHistory: ['artifacts', page('a')],
      worktreeNavHistoryIndex: 1,
      previousViewBeforePlugins: 'tasks'
    })
    store.getState().closePluginsPage()
    expect(place(store.getState())).toEqual(['tasks', 0])
  })

  it('reaches the workspace by closing Tasks and a page opened from each other', () => {
    const store = storeWith({
      activeView: 'tasks',
      worktreeNavHistory: ['tasks', page('a'), 'tasks'],
      worktreeNavHistoryIndex: 2,
      previousViewBeforeTasks: 'plugins',
      previousViewBeforePlugins: 'tasks'
    })
    store.getState().closeTaskPage()
    store.getState().closePluginsPage()
    expect(place(store.getState())).toEqual(['tasks', 0])
    store.getState().closeTaskPage()
    store.getState().closePluginsPage()
    expect(place(store.getState())).toEqual(['terminal', 0])
  })

  it('goes Back to a running page whose plugin is also listed as off', () => {
    const store = storeWith({
      activeView: 'tasks',
      settings: {
        ...getDefaultSettings('/home/sample'),
        pluginSystemEnabled: true,
        disabledPlugins: ['sample.a']
      },
      worktreeNavHistory: [page('a'), 'tasks'],
      worktreeNavHistoryIndex: 1,
      livePluginPages: [page('a').tabKey]
    })
    store.getState().goBackWorktree()
    expect(place(store.getState())).toEqual(['plugins', 0])
  })

  it('goes Back past a page that can no longer open', () => {
    const store = storeWith({
      worktreeNavHistory: ['tasks', page('gone'), page('a')],
      worktreeNavHistoryIndex: 2,
      livePluginPages: [page('a').tabKey]
    })
    store.getState().goBackWorktree()
    expect(place(store.getState())).toEqual(['tasks', 0])
  })

  it('returns from a start page to the page it was last opened over', () => {
    const store = storeWith({ worktreeNavHistory: [page('a')], worktreeNavHistoryIndex: 0 })
    const opened = openStartPage([], {}, store.getState())
    const { id } = opened[0]
    store.setState({
      worktreeNavHistory: [page('a'), { kind: 'start-page', id }, page('b')],
      worktreeNavHistoryIndex: 2
    })
    // Back from page b shows the start page again.
    store.setState({
      startPages: showStartPage(leaveStartPage(opened), id, store.getState()),
      worktreeNavHistoryIndex: 1,
      activeView: 'terminal'
    })
    store.getState().leaveStartPage({ returns: true })
    expect(place(store.getState())).toEqual(['plugins', 2])
  })

  it('saves the view behind an open page, because history is not saved', () => {
    const open = {
      activeView: 'plugins' as const,
      previousViewBeforePlugins: 'tasks' as const,
      worktreeNavHistory: [page('a')],
      worktreeNavHistoryIndex: 0
    }
    expect(selectPersistedActiveView(open)).toBe('tasks')
    expect(selectPersistedActiveView({ ...open, worktreeNavHistory: ['plugins'] })).toBe('plugins')

    // Back to an older page: the recorded opener belongs to a later one.
    const store = storeWith({
      ...open,
      worktreeNavHistory: ['artifacts', page('a'), 'tasks', page('b')],
      worktreeNavHistoryIndex: 1
    })
    expect(selectPersistedActiveView(store.getState())).toBe('artifacts')
    store.getState().setAppRailIntroStage('preview')
    store.setState({ activeView: 'terminal', worktreeNavHistoryIndex: 2 })
    expect(selectPersistedActiveView(store.getState())).toBe('artifacts')
  })

  it('keeps history on the active workspace when closing a plugin page after going Back', () => {
    const worktreesByRepo = twoWorktrees()
    const store = storeWith({
      activeView: 'terminal',
      activeWorktreeId: WT_B,
      worktreesByRepo,
      worktreeNavHistory: [WT_A, page('a'), WT_B],
      worktreeNavHistoryIndex: 2
    })
    store.getState().goBackWorktree()
    store.getState().closePluginsPage()
    expect(place(store.getState())).toEqual(['terminal', 2])
    expect(canGoBackWorktreeHistory(store.getState())).toBe(true)
    expect(canGoForwardWorktreeHistory(store.getState())).toBe(false)
    store.getState().recordWorktreeVisit(WT_A)
    expect(store.getState().worktreeNavHistory).toEqual([WT_A, page('a'), WT_B, WT_A])
    expect(store.getState().worktreeNavHistoryIndex).toBe(3)

    const builtIn = storeWith({
      activeView: 'terminal',
      activeWorktreeId: WT_B,
      worktreesByRepo,
      worktreeNavHistory: ['plugins', WT_B],
      worktreeNavHistoryIndex: 1
    })
    builtIn.getState().goBackWorktree()
    builtIn.getState().closePluginsPage()
    expect(place(builtIn.getState())).toEqual(['terminal', 1])
  })

  it('matches the active host copy when twin worktrees share an id across hosts', () => {
    const id = 'repo1::/tmp/wt'
    const store = storeWith({
      activeView: 'terminal',
      activeWorktreeId: id,
      activeWorkspaceExecutionHostId: 'ssh:box',
      worktreesByRepo: {
        repo1: [
          makeWorktree({ id, repoId: 'repo1', hostId: 'local' }),
          makeWorktree({ id, repoId: 'repo1', hostId: 'ssh:box' })
        ]
      },
      worktreeNavHistory: [
        composeWorktreeHostIdentity('local', id),
        page('a'),
        composeWorktreeHostIdentity('ssh:box', id)
      ],
      worktreeNavHistoryIndex: 2
    })
    store.getState().goBackWorktree()
    store.getState().closePluginsPage()
    expect(place(store.getState())).toEqual(['terminal', 2])
  })

  it('stays on a shown start page and aligns with the active workspace once left', () => {
    const store = storeWith({
      activeView: 'terminal',
      activeWorktreeId: WT_A,
      settings: { ...getDefaultSettings('/home/sample'), experimentalUnifiedSidebar: true },
      worktreesByRepo: twoWorktrees(),
      worktreeNavHistory: [WT_A],
      worktreeNavHistoryIndex: 0
    })
    const opened = openStartPage([], {}, store.getState())
    const startEntry = { kind: 'start-page' as const, id: opened[0].id }
    store.setState({
      activeView: 'plugins',
      startPages: opened,
      worktreeNavHistory: [WT_A, startEntry, page('a')],
      worktreeNavHistoryIndex: 2
    })
    store.getState().closePluginsPage()
    expect(place(store.getState())).toEqual(['terminal', 1])

    store.setState({
      activeView: 'terminal',
      activeWorktreeId: WT_B,
      startPages: leaveStartPage(opened),
      worktreeNavHistory: [WT_A, startEntry, page('a'), WT_B],
      worktreeNavHistoryIndex: 3
    })
    store.getState().goBackWorktree()
    store.getState().closePluginsPage()
    expect(place(store.getState())).toEqual(['terminal', 3])
  })

  it('aligns history with the active workspace when returning from App Rail', () => {
    const store = storeWith({
      activeView: 'terminal',
      activeWorktreeId: WT_B,
      previousViewBeforeTasks: 'terminal',
      worktreesByRepo: twoWorktrees(),
      worktreeNavHistory: [WT_B, WT_A, 'tasks', page('a'), WT_B],
      worktreeNavHistoryIndex: 4
    })
    store.getState().goBackWorktree()
    returnToTerminalView(store)
    expect(place(store.getState())).toEqual(['terminal', 4])
  })
})
