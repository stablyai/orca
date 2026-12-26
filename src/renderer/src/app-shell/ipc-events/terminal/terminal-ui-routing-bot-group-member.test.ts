// @vitest-environment happy-dom
// A bot group member's chat is read in its room: a focus the person asked for opens the room, with
// no tab for the chat and over one `bots.chats.open` gave it before.
import type * as RuntimeLayoutClientModule from '@/runtime/workspace-layout/frames/runtime-layout-client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { applyLocalStructuredSessionTabSnapshots } from '@/runtime/local-structured-session-tabs-sync/snapshot-apply'
import { applyWebSessionTabsStorePatch } from '@/runtime/web-session-tabs-sync/snapshots/store-patch'
import { localStructuredSessionVersionByWorktree } from '@/runtime/local-structured-session-tabs-sync/inventory-generation-fence'
import { resolveWebSessionVisibleTabId } from '@/runtime/web-session-tabs-sync/navigation/web-session-focus-intent'
import {
  makeSnapshot,
  resetWebSessionTabsSyncTestState
} from '@/runtime/web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import { registerTerminalUiRoutingIpcBridge } from './terminal-ui-routing-ipc-bridge'

vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) => ({
  ...(await importOriginal<typeof RuntimeLayoutClientModule>()),
  subscribeRuntimeLayout: () => ({ close: () => {} })
}))
const activateAiVaultStructuredSession = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/lib/agent-session/open/activate-ai-vault-structured-session', () => ({
  activateAiVaultStructuredSession
}))

// What the computer answers when the window reads its group list again.
const readBotGroupsForOpen = vi.hoisted(() => vi.fn())
vi.mock('@/lib/bot-group-list', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readBotGroupsForOpen
}))

const HOME = 'repo-1::/bots/home'
const MEMBER = 'bot-group-member-scout'
type Listener = (payload: unknown) => void
const listeners = new Map<string, Listener>()
let unsubs: (() => void)[] = []

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  resetWebSessionTabsSyncTestState()
  localStructuredSessionVersionByWorktree.clear()
  activateAiVaultStructuredSession.mockClear()
  readBotGroupsForOpen.mockReset().mockResolvedValue(undefined)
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
  for (const unsub of unsubs) {
    unsub()
  }
  unsubs = []
  listeners.clear()
  vi.unstubAllGlobals()
})

/** The home lists these chats as tabs, `side` shown. */
function homeLists(sessionIds: string[], snapshotVersion = 1): void {
  const ids = sessionIds.map((sessionId) => `agent-session:${sessionId}`)
  const snapshot = makeSnapshot(
    sessionIds.map((sessionId, index) => ({
      type: 'agent-session' as const,
      id: ids[index]!,
      sessionId,
      agent: 'claude' as const,
      title: sessionId,
      isActive: sessionId === 'side'
    })),
    {
      worktree: HOME,
      publicationEpoch: 'structured:1',
      snapshotVersion,
      activeGroupId: 'host-group',
      activeTabId: 'agent-session:side',
      activeTabType: 'agent-session',
      tabGroups: [{ id: 'host-group', activeTabId: 'agent-session:side', tabOrder: ids }]
    }
  )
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

const room = (sessionId: string) => ({
  id: 'room-1',
  name: 'Release',
  hostId: 'local' as const,
  revision: 1,
  createdAt: 0,
  folder: '/work/release',
  folderWorkspaceId: 'release',
  replyMode: { kind: 'all' as const },
  members: [{ botId: 'bot-0', sessionId }]
})

const focus = (sessionId: string, userInitiated: boolean) =>
  listeners.get('onFocusEditorTab')!({
    tabId: `agent-session:${sessionId}`,
    worktreeId: HOME,
    ...(userInitiated ? { userInitiated } : {})
  })

it.each([
  ['has no tab', ['side']],
  ['already has a tab', ['side', MEMBER]]
])('opens the room of a member chat that %s when the person asks', async (_, chats) => {
  useAppStore.setState({ activeWorktreeId: HOME })
  homeLists(chats)
  focus(MEMBER, true)
  await vi.waitFor(() =>
    expect(activateAiVaultStructuredSession).toHaveBeenCalledWith({
      structuredSession: { sessionId: MEMBER, workspaceId: HOME }
    })
  )
  expect(shown()).toBe('side')
})

/** The window's own list, and the one its computer answers with now. */
function groupLists(stale: string[], fresh: string[]): void {
  publishBotGroups(stale.map(room), 'local')
  readBotGroupsForOpen.mockResolvedValue(fresh.map(room))
}

it.each([
  ['the window’s list holds it', [MEMBER]],
  ['the window’s list is too old to hold it', []]
])('opens the room of a member chat when %s', async (_, stale) => {
  groupLists(stale, [MEMBER])
  useAppStore.setState({ activeWorktreeId: HOME })
  homeLists(['side', MEMBER])
  focus(MEMBER, true)
  await vi.waitFor(() => expect(activateAiVaultStructuredSession).toHaveBeenCalled())
  expect(shown()).toBe('side')
})

it.each([
  ['the window’s list lost it', []],
  ['the window’s list is too old to know', [MEMBER]]
])('shows the tab of a member chat whose room is gone, when %s', async (_, stale) => {
  groupLists(stale, [])
  useAppStore.setState({ activeWorktreeId: HOME })
  homeLists(['side', MEMBER])
  focus(MEMBER, true)
  await vi.waitFor(() => expect(shown()).toBe(MEMBER))
  expect(activateAiVaultStructuredSession).not.toHaveBeenCalled()
})

it('follows a member chat whose room is gone once its tab is listed', async () => {
  groupLists([], [])
  useAppStore.setState({ activeWorktreeId: HOME })
  homeLists(['side'])
  focus(MEMBER, true)
  await new Promise((resolve) => setTimeout(resolve, 0))
  homeLists(['side', MEMBER], 2)
  expect(shown()).toBe(MEMBER)
  expect(activateAiVaultStructuredSession).not.toHaveBeenCalled()
})

it.each([
  ['a room that is there', [MEMBER]],
  ['a room that is gone', []]
])('takes no one back from where they went while %s was read', async (_, fresh) => {
  const read = Promise.withResolvers<unknown>()
  readBotGroupsForOpen.mockReturnValue(read.promise)
  useAppStore.setState({ activeWorktreeId: HOME })
  homeLists(['side', MEMBER])
  focus(MEMBER, true)
  useAppStore.setState({ activeWorktreeId: 'repo-2::/elsewhere' })
  read.resolve(fresh.map(room))
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(activateAiVaultStructuredSession).not.toHaveBeenCalled()
  expect(useAppStore.getState().activeWorktreeId).toBe('repo-2::/elsewhere')
  expect(shown()).toBe('side')
})
