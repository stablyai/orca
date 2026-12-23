import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  BOT_VIEW_PAYLOAD_VERSION,
  parseBotViewWindowPayload,
  type BotViewWindowPayload
} from '../../../../shared/window-ownership/bot-view-window'
import { useAppStore } from '@/store/index'
import {
  applyBotViewWindowPayloadToStore,
  buildBotViewWindowPayload,
  hasLoadedBotViewInitialPayload,
  hydrateBotViewWindowStartupState,
  type BotViewBotRef
} from './bot-view-window-state'

const WORKSPACE_KEY = 'folder:bot-home-1'

const BOT: BotViewBotRef = {
  id: 'bot-1',
  hostId: LOCAL_EXECUTION_HOST_ID,
  name: 'Helper Bot',
  folderWorkspaceId: 'bot-home-1'
}

afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState({
    activeWorktreeId: null,
    activeWorkspaceKey: null,
    activeWorkspaceExecutionHostId: null,
    unifiedTabsByWorktree: {},
    groupsByWorktree: {},
    activeGroupIdByWorktree: {},
    layoutByWorktree: {}
  })
})

describe('bot-view-window-persistence round-trip', () => {
  it('persists split chat layouts while excluding non-chat tabs and restores exact groups/layout', () => {
    useAppStore.setState({
      activeWorktreeId: WORKSPACE_KEY,
      activeWorkspaceKey: WORKSPACE_KEY,
      activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
      unifiedTabsByWorktree: {
        [WORKSPACE_KEY]: [
          {
            id: 'agent-session:sess-home',
            worktreeId: WORKSPACE_KEY,
            groupId: 'g-left',
            contentType: 'agent-session',
            entityId: 'sess-home',
            label: 'Home',
            customLabel: null,
            color: null,
            sortOrder: 0,
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            agentSessionAgent: 'claude',
            createdAt: 10
          },
          {
            id: 'agent-session:sess-side',
            worktreeId: WORKSPACE_KEY,
            groupId: 'g-right',
            contentType: 'agent-session',
            entityId: 'sess-side',
            label: 'Side Chat',
            customLabel: null,
            color: null,
            sortOrder: 1,
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            agentSessionAgent: 'claude',
            createdAt: 20
          },
          {
            id: 'term-1',
            worktreeId: WORKSPACE_KEY,
            groupId: 'g-right',
            contentType: 'terminal',
            entityId: 'term-1',
            label: 'Shell',
            customLabel: null,
            color: null,
            sortOrder: 2,
            createdAt: 30
          }
        ]
      },
      groupsByWorktree: {
        [WORKSPACE_KEY]: [
          {
            id: 'g-left',
            worktreeId: WORKSPACE_KEY,
            tabOrder: ['agent-session:sess-home'],
            activeTabId: 'agent-session:sess-home',
            recentTabIds: ['agent-session:sess-home']
          },
          {
            id: 'g-right',
            worktreeId: WORKSPACE_KEY,
            tabOrder: ['agent-session:sess-side', 'term-1'],
            activeTabId: 'term-1',
            recentTabIds: ['term-1', 'agent-session:sess-side']
          }
        ]
      },
      activeGroupIdByWorktree: { [WORKSPACE_KEY]: 'g-right' },
      layoutByWorktree: {
        [WORKSPACE_KEY]: {
          type: 'split',
          direction: 'horizontal',
          ratio: 0.35,
          first: { type: 'leaf', groupId: 'g-left' },
          second: { type: 'leaf', groupId: 'g-right' }
        }
      }
    })

    const saved = buildBotViewWindowPayload(useAppStore.getState(), [BOT])
    const parsed = parseBotViewWindowPayload(JSON.parse(JSON.stringify(saved)))
    expect(parsed).not.toBeNull()

    useAppStore.setState({
      unifiedTabsByWorktree: {},
      groupsByWorktree: {},
      activeGroupIdByWorktree: {},
      layoutByWorktree: {}
    })

    applyBotViewWindowPayloadToStore(parsed)
    const restored = useAppStore.getState()

    expect(restored.unifiedTabsByWorktree[WORKSPACE_KEY]?.map((tab) => tab.id)).toEqual([
      'agent-session:sess-home',
      'agent-session:sess-side'
    ])
    expect(restored.groupsByWorktree[WORKSPACE_KEY]).toEqual([
      {
        id: 'g-left',
        worktreeId: WORKSPACE_KEY,
        tabOrder: ['agent-session:sess-home'],
        activeTabId: 'agent-session:sess-home',
        recentTabIds: ['agent-session:sess-home']
      },
      {
        id: 'g-right',
        worktreeId: WORKSPACE_KEY,
        tabOrder: ['agent-session:sess-side'],
        activeTabId: 'agent-session:sess-side',
        recentTabIds: ['agent-session:sess-side']
      }
    ])
    expect(restored.activeGroupIdByWorktree[WORKSPACE_KEY]).toBe('g-right')
    expect(restored.layoutByWorktree[WORKSPACE_KEY]).toEqual({
      type: 'split',
      direction: 'horizontal',
      ratio: 0.35,
      first: { type: 'leaf', groupId: 'g-left' },
      second: { type: 'leaf', groupId: 'g-right' }
    })
  })

  it('preserves live tabs and active workspace opened while startup payload read is pending', async () => {
    const LIVE_WORKSPACE_KEY = 'folder:bot-live-2'
    let resolveRead: ((payload: BotViewWindowPayload | null) => void) | undefined
    const getBotViewState = vi.fn(
      () =>
        new Promise<BotViewWindowPayload | null>((resolve) => {
          resolveRead = resolve
        })
    )
    vi.stubGlobal('window', { api: { ownership: { getBotViewState } } })

    const hydrating = hydrateBotViewWindowStartupState()

    // Simulate user opening a chat from the sidebar before getBotViewState resolves.
    useAppStore.setState({
      activeWorktreeId: LIVE_WORKSPACE_KEY,
      activeWorkspaceKey: LIVE_WORKSPACE_KEY,
      activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
      unifiedTabsByWorktree: {
        [LIVE_WORKSPACE_KEY]: [
          {
            id: 'agent-session:sess-live',
            worktreeId: LIVE_WORKSPACE_KEY,
            groupId: 'g-live',
            contentType: 'agent-session',
            entityId: 'sess-live',
            label: 'Live Chat',
            customLabel: null,
            color: null,
            sortOrder: 0,
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            agentSessionAgent: 'claude',
            createdAt: 100
          }
        ]
      },
      groupsByWorktree: {
        [LIVE_WORKSPACE_KEY]: [
          {
            id: 'g-live',
            worktreeId: LIVE_WORKSPACE_KEY,
            tabOrder: ['agent-session:sess-live'],
            activeTabId: 'agent-session:sess-live',
            recentTabIds: ['agent-session:sess-live']
          }
        ]
      },
      activeGroupIdByWorktree: { [LIVE_WORKSPACE_KEY]: 'g-live' },
      layoutByWorktree: { [LIVE_WORKSPACE_KEY]: { type: 'leaf', groupId: 'g-live' } }
    })

    resolveRead?.({
      v: BOT_VIEW_PAYLOAD_VERSION,
      kind: 'bot-view',
      activeBot: null,
      activeWorkspace: null,
      workspaces: {
        [WORKSPACE_KEY]: {
          tabs: [
            {
              id: 'agent-session:sess-stored',
              worktreeId: WORKSPACE_KEY,
              groupId: 'g-stored',
              contentType: 'agent-session',
              entityId: 'sess-stored',
              label: 'Stored Chat',
              createdAt: 10
            }
          ],
          groups: [
            {
              id: 'g-stored',
              tabOrder: ['agent-session:sess-stored'],
              activeTabId: 'agent-session:sess-stored',
              recentTabIds: ['agent-session:sess-stored']
            }
          ],
          activeGroupId: 'g-stored'
        }
      }
    })
    await hydrating

    const state = useAppStore.getState()
    expect(hasLoadedBotViewInitialPayload()).toBe(true)
    expect(state.activeWorktreeId).toBe(LIVE_WORKSPACE_KEY)
    expect(state.unifiedTabsByWorktree[LIVE_WORKSPACE_KEY]?.map((tab) => tab.id)).toEqual([
      'agent-session:sess-live'
    ])
    expect(state.unifiedTabsByWorktree[WORKSPACE_KEY]?.map((tab) => tab.id)).toEqual([
      'agent-session:sess-stored'
    ])
  })

  it('keeps saving disabled and preserves live tabs when startup payload read fails', async () => {
    const getBotViewState = vi.fn().mockRejectedValue(new Error('ipc transient failure'))
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal('window', { api: { ownership: { getBotViewState } } })

    try {
      useAppStore.setState({
        unifiedTabsByWorktree: {
          [WORKSPACE_KEY]: [
            {
              id: 'agent-session:sess-existing',
              worktreeId: WORKSPACE_KEY,
              groupId: 'g-1',
              contentType: 'agent-session',
              entityId: 'sess-existing',
              label: 'Existing',
              customLabel: null,
              color: null,
              sortOrder: 0,
              createdAt: 10
            }
          ]
        }
      })

      await hydrateBotViewWindowStartupState()

      const state = useAppStore.getState()
      expect(hasLoadedBotViewInitialPayload()).toBe(false)
      expect(state.workspaceSessionReady).toBe(true)
      expect(state.startupSessionHydrated).toBe(true)
      expect(state.hydrationSucceeded).toBe(false)
      expect(state.unifiedTabsByWorktree[WORKSPACE_KEY]?.map((tab) => tab.id)).toEqual([
        'agent-session:sess-existing'
      ])
    } finally {
      warnSpy.mockRestore()
    }
  })
})
