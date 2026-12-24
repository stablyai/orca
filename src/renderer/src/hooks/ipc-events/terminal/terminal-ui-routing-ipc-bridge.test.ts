// @vitest-environment happy-dom
// The host focuses a chat it just made (a new Home in the old one's place) before the window lists it.
import type * as RuntimeLayoutClientModule from '@/runtime/workspace-layout/frames/runtime-layout-client'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useWorkspaceBoardPanel } from '@/components/sidebar/workspace-board/surface/useWorkspaceBoardPanel'
import { registerSettingsLeaveGuard } from '@/components/settings/page/settings-leave-guard'
import { useAppStore } from '@/store/index'
import { applyLocalStructuredSessionTabSnapshots } from '@/runtime/local-structured-session-tabs-sync/snapshot-apply'
import { applyWebSessionTabsStorePatch } from '@/runtime/web-session-tabs-sync/snapshots/store-patch'
import { localStructuredSessionVersionByWorktree } from '@/runtime/local-structured-session-tabs-sync/inventory-generation-fence'
import { resolveWebSessionVisibleTabId } from '@/runtime/web-session-tabs-sync/navigation/web-session-focus-intent'
import { openWorkspaceLayoutFrameSync } from '@/runtime/workspace-layout/frames/workspace-layout-frame-sync'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { PublishedWorkspaceLayout } from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import {
  diffPublishedLayouts,
  indexPublishedLayout
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-records'
import {
  makeSnapshot,
  resetWebSessionTabsSyncTestState
} from '@/runtime/web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import { registerTerminalUiRoutingIpcBridge } from './terminal-ui-routing-ipc-bridge'

vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeLayoutClientModule>()),
  subscribeRuntimeLayout: () => ({ close: () => {} })
}))

const HOME = 'repo-1::/bots/home'
type Listener = (payload: unknown) => void
const listeners = new Map<string, Listener>()
let unsubs: (() => void)[] = []

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  resetWebSessionTabsSyncTestState()
  localStructuredSessionVersionByWorktree.clear()
  const ui = new Proxy(
    {},
    {
      get: (_target, name: string) =>
        name.startsWith('on')
          ? (listener: Listener) => {
              listeners.set(name, listener)
              return () => listeners.delete(name)
            }
          : () => undefined
    }
  )
  vi.stubGlobal('api', { ...window.api, ui })
  registerTerminalUiRoutingIpcBridge(unsubs)
})

afterEach(() => {
  cleanup()
  for (const unsub of unsubs) {
    unsub()
  }
  unsubs = []
  listeners.clear()
  vi.unstubAllGlobals()
})

/** The host's chat list for the home: these chats, in this order, `active` being the host's own pick. */
function hostLists(sessionIds: string[], snapshotVersion: number, active?: string): void {
  const ids = sessionIds.map((sessionId) => `agent-session:${sessionId}`)
  const snapshot = makeSnapshot(
    sessionIds.map((sessionId, index) => ({
      type: 'agent-session' as const,
      id: ids[index]!,
      sessionId,
      agent: 'claude' as const,
      title: sessionId,
      isActive: sessionId === active
    })),
    {
      worktree: HOME,
      publicationEpoch: 'structured:1',
      snapshotVersion,
      activeGroupId: 'host-group',
      activeTabId: active ? `agent-session:${active}` : null,
      activeTabType: active ? 'agent-session' : null,
      tabGroups: [
        {
          id: 'host-group',
          activeTabId: active ? `agent-session:${active}` : null,
          tabOrder: ids
        }
      ]
    }
  )
  // Drive snapshot mirror application directly without layout-owner frame suppression.
  applyWebSessionTabsStorePatch(
    (state, changedAgentPaneKeys) =>
      applyLocalStructuredSessionTabSnapshots(
        state,
        [snapshot],
        undefined,
        undefined,
        undefined,
        changedAgentPaneKeys
      ),
    { frames: [] },
    undefined,
    false,
    [HOME]
  )()
}

const shown = () => {
  const state = useAppStore.getState()
  const id = resolveWebSessionVisibleTabId(state, HOME)
  return state.unifiedTabsByWorktree[HOME]?.find((tab) => tab.id === id)?.entityId ?? null
}

/** The window's own pick of a listed chat in the home. */
function pick(sessionId: string): void {
  const store = useAppStore.getState()
  const tab = store.unifiedTabsByWorktree[HOME]!.find((entry) => entry.entityId === sessionId)!
  store.focusGroup(HOME, tab.groupId)
  store.activateTab(tab.id, { worktreeId: HOME })
}

const focusInPlace = (sessionId: string) =>
  listeners.get('onFocusEditorTab')!({
    tabId: `agent-session:${sessionId}`,
    worktreeId: HOME,
    inPlace: true
  })

const homeShown = { activeWorktreeId: HOME, activeView: 'terminal' as const }
const otherShown = { activeWorktreeId: 'repo-2::/elsewhere', activeView: 'terminal' as const }
const settingsShown = { activeWorktreeId: HOME, activeView: 'settings' as const }

it.each([
  ['shows the home', 'before', homeShown],
  ['shows the home', 'after', homeShown],
  ['shows another workspace', 'before', otherShown],
  ['shows another workspace', 'after', otherShown],
  ['shows Settings over the home', 'before', settingsShown],
  ['shows Settings over the home', 'after', settingsShown]
])(
  'a window that %s gets the new Home in the old one’s place and stays put, focused %s it is listed',
  (_, order, view) => {
    useAppStore.setState(view)
    hostLists(['side', 'old-home'], 1)
    pick('side')
    pick('old-home')
    // The close of the old Home leaves the most recent other chat in its place.
    hostLists(['side'], 2)
    expect(shown()).toBe('side')

    // Main publishes the new Home as its active tab, as the reset's activation does.
    if (order === 'after') {
      hostLists(['side', 'new-home'], 3, 'new-home')
      focusInPlace('new-home')
    } else {
      focusInPlace('new-home')
      hostLists(['side', 'new-home'], 3, 'new-home')
    }

    expect(shown()).toBe('new-home')
    expect(useAppStore.getState()).toMatchObject(view)
    const newHome = useAppStore
      .getState()
      .unifiedTabsByWorktree[HOME]!.find((tab) => tab.entityId === 'new-home')!
    expect(newHome.lastFocusedAt).toBeUndefined()
  }
)

it('leaves a chat the user picked before the new Home was listed', () => {
  useAppStore.setState({ activeWorktreeId: HOME })
  hostLists(['side', 'other'], 1)
  pick('side')
  focusInPlace('new-home')
  pick('other')
  hostLists(['side', 'other', 'new-home'], 2, 'new-home')
  expect(shown()).toBe('other')
})

it('closes the Dashboard drawer and Workspace Board on a dismissal, never on a plain focus', () => {
  useAppStore.setState({ ...homeShown, agentDashboardDrawerOpen: true })
  hostLists(['side'], 1)
  const { result: board } = renderHook(() => useWorkspaceBoardPanel())
  act(() => board.current.openWorkspaceBoard())
  const overlays = () => ({
    drawer: useAppStore.getState().agentDashboardDrawerOpen,
    board: board.current.workspaceBoardOpen
  })

  act(() => {
    listeners.get('onFocusTerminal')!({ worktreeId: HOME, tabId: 'term-1', leafId: null })
    listeners.get('onFocusEditorTab')!({
      worktreeId: HOME,
      tabId: 'agent-session:side',
      userInitiated: true
    })
  })
  expect(shown()).toBe('side')
  expect(overlays()).toEqual({ drawer: true, board: true })

  act(() => listeners.get('onDismissWorkspaceOverlays')!(undefined))
  expect(overlays()).toEqual({ drawer: false, board: false })
})

function publishedHomeLayout(sessionIds: string[]): PublishedWorkspaceLayout {
  const tabIds = sessionIds.map((sessionId) => `agent-session:${sessionId}`)
  return {
    worktreeId: HOME,
    groups: [{ id: 'host-group', tabIds }],
    groupLayout: { type: 'leaf', groupId: 'host-group' },
    tabs: sessionIds.map((sessionId, index) => ({
      id: `agent-session:${sessionId}`,
      kind: 'agent-session' as const,
      entityId: sessionId,
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      createdAt: index + 1,
      customTitle: null,
      color: null,
      agentSessionAgent: 'claude' as const
    })),
    editorFiles: [],
    browserTabs: []
  }
}

describe('main-owned layout frames', () => {
  let frameSync: ReturnType<typeof openWorkspaceLayoutFrameSync> | null = null
  let lastPublished: PublishedWorkspaceLayout | null = null
  let seq = 0

  beforeEach(() => {
    lastPublished = null
    seq = 0
    frameSync = openWorkspaceLayoutFrameSync(useAppStore, {
      target: { kind: 'local' },
      draws: () => (key) => key === HOME
    })
    frameSync.start()
  })

  afterEach(() => {
    frameSync?.close()
    frameSync = null
  })

  async function frameLists(sessionIds: string[]): Promise<void> {
    const next = publishedHomeLayout(sessionIds)
    seq += 1
    if (lastPublished === null) {
      frameSync!.receive({
        type: 'snapshot',
        epoch: 'frame:1',
        seq,
        workspaces: [{ key: HOME, layout: next }]
      })
    } else {
      const change = diffPublishedLayouts(
        HOME,
        indexPublishedLayout(lastPublished),
        indexPublishedLayout(next),
        next
      )
      if (change) {
        frameSync!.receive({
          type: 'records',
          epoch: 'frame:1',
          seq,
          workspaces: [change]
        })
      }
    }
    lastPublished = next
    await Promise.resolve()
  }

  it.each([
    ['shows the home', 'before', homeShown],
    ['shows the home', 'after', homeShown],
    ['shows another workspace', 'before', otherShown],
    ['shows another workspace', 'after', otherShown],
    ['shows Settings over the home', 'before', settingsShown],
    ['shows Settings over the home', 'after', settingsShown]
  ])(
    'a window that %s gets the new Home in the old one’s place via frames and stays put, focused %s it is listed',
    async (_, order, view) => {
      useAppStore.setState(view)
      await frameLists(['side', 'old-home'])
      pick('side')
      pick('old-home')
      await frameLists(['side'])
      expect(shown()).toBe('side')

      if (order === 'after') {
        await frameLists(['side', 'new-home'])
        focusInPlace('new-home')
      } else {
        focusInPlace('new-home')
        await frameLists(['side', 'new-home'])
      }

      expect(shown()).toBe('new-home')
      expect(useAppStore.getState()).toMatchObject(view)
      const newHome = useAppStore
        .getState()
        .unifiedTabsByWorktree[HOME]!.find((tab) => tab.entityId === 'new-home')!
      expect(newHome.lastFocusedAt).toBeUndefined()
    }
  )
})

it('consults the Settings leave guard before onFocusTerminal or onFocusEditorTab leaves Settings', async () => {
  useAppStore.setState({ activeWorktreeId: HOME, activeView: 'settings' })
  hostLists(['side'], 1)

  let approve = false
  const confirmLeave = vi.fn(async () => approve)
  const unregister = registerSettingsLeaveGuard(confirmLeave)
  try {
    act(() => {
      listeners.get('onFocusTerminal')!({ worktreeId: HOME, tabId: 'term-1', leafId: null })
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(confirmLeave).toHaveBeenCalledTimes(1)
    expect(useAppStore.getState().activeView).toBe('settings')

    act(() => {
      listeners.get('onFocusEditorTab')!({
        worktreeId: HOME,
        tabId: 'agent-session:side',
        userInitiated: true
      })
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(confirmLeave).toHaveBeenCalledTimes(2)
    expect(useAppStore.getState().activeView).toBe('settings')

    approve = true
    act(() => {
      listeners.get('onFocusTerminal')!({ worktreeId: HOME, tabId: 'term-1', leafId: null })
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(confirmLeave).toHaveBeenCalledTimes(3)
    expect(useAppStore.getState().activeView).toBe('terminal')
  } finally {
    unregister()
  }
})
