// @vitest-environment happy-dom
// A bot group member's chat is read in its room: a focus the person asked for opens the room, with
// no tab for the chat and over one `bots.chats.open` gave it before.
import type * as RuntimeLayoutClientModule from '@/runtime/workspace-layout/frames/runtime-layout-client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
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
function homeLists(sessionIds: string[]): void {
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
      snapshotVersion: 1,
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
