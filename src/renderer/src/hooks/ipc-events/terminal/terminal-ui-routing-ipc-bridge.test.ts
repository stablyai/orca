// @vitest-environment happy-dom
// The host focuses a chat it just made (a new Home in the old one's place) before the window lists it.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { applyStructuredSessionTabSnapshots } from '@/runtime/local-structured-session-tabs-sync/snapshot-apply'
import { localStructuredSessionVersionByWorktree } from '@/runtime/local-structured-session-tabs-sync/inventory-generation-fence'
import { resolveWebSessionVisibleTabId } from '@/runtime/web-session-tabs-sync/navigation/web-session-focus-intent'
import {
  makeSnapshot,
  resetWebSessionTabsSyncTestState
} from '@/runtime/web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import { registerTerminalUiRoutingIpcBridge } from './terminal-ui-routing-ipc-bridge'

const HOME = 'repo-1::/bots/home'
type Listener = (payload: unknown) => void
const listeners = new Map<string, Listener>()
const replies = new Map<string, unknown[]>()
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
          : (payload: unknown) => {
              const bucket = replies.get(name) ?? []
              bucket.push(payload)
              replies.set(name, bucket)
              return undefined
            }
    }
  )
  vi.stubGlobal('api', { ...window.api, ui })
  registerTerminalUiRoutingIpcBridge(unsubs)
})

afterEach(() => {
  for (const unsub of unsubs) {
    unsub()
  }
  unsubs = []
  listeners.clear()
  replies.clear()
  vi.unstubAllGlobals()
})

/** The host's chat list for the home: these chats, in this order, `active` being the host's own pick. */
function hostLists(sessionIds: string[], snapshotVersion: number, active?: string): void {
  const ids = sessionIds.map((sessionId) => `agent-session:${sessionId}`)
  applyStructuredSessionTabSnapshots([
    makeSnapshot(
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
  ])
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

it('acknowledges setPaneTitle with the stored title after updating layout, or applied: false when missing', () => {
  const tabId = 'tab-pane-title'
  const leafId = '11111111-1111-4111-8111-111111111111'
  useAppStore.setState({
    terminalLayoutsByTabId: {
      [tabId]: {
        root: { type: 'leaf', leafId },
        activeLeafId: leafId,
        expandedLeafId: null
      }
    }
  })

  listeners.get('onSetPaneTitle')!({ requestId: 'req-1', tabId, leafId, title: ' Build ' })
  expect(useAppStore.getState().terminalLayoutsByTabId[tabId]?.titlesByLeafId?.[leafId]).toBe(
    'Build'
  )
  expect(replies.get('replySetPaneTitle')).toEqual([
    { requestId: 'req-1', applied: true, title: 'Build' }
  ])

  listeners.get('onSetPaneTitle')!({ requestId: 'req-2', tabId: 'missing', leafId, title: 'Nope' })
  expect(replies.get('replySetPaneTitle')).toEqual([
    { requestId: 'req-1', applied: true, title: 'Build' },
    { requestId: 'req-2', applied: false, title: null }
  ])
})

it('acknowledges renameTerminal with the stored customTitle, or applied: false when the tab is absent', () => {
  const tabId = 'tab-rename-1'
  useAppStore.setState({
    tabsByWorktree: {
      [HOME]: [
        {
          id: tabId,
          ptyId: 'pty-1',
          worktreeId: HOME,
          title: 'Terminal 1',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    }
  })

  listeners.get('onRenameTerminal')!({ requestId: 'req-tab-1', tabId, title: ' Server ' })
  expect(useAppStore.getState().tabsByWorktree[HOME]?.[0]?.customTitle).toBe('Server')
  expect(replies.get('replyRenameTerminal')).toEqual([
    { requestId: 'req-tab-1', applied: true, title: 'Server' }
  ])

  listeners.get('onRenameTerminal')!({ requestId: 'req-tab-2', tabId: 'missing', title: 'Lost' })
  expect(replies.get('replyRenameTerminal')).toEqual([
    { requestId: 'req-tab-1', applied: true, title: 'Server' },
    { requestId: 'req-tab-2', applied: false, title: null }
  ])
})
