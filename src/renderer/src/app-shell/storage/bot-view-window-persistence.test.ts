import { afterEach, describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { parseBotViewWindowPayload } from '../../../../shared/window-ownership/bot-view-window'
import { useAppStore } from '@/store/index'
import {
  applyBotViewWindowPayloadToStore,
  buildBotViewWindowPayload,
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
})
