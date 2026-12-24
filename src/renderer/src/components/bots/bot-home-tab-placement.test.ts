import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { installBotHomeTabPlacement } from './bot-home-tab-placement'

const BOT = {
  id: 'bot',
  hostId: 'local',
  chatSessionId: 'home-session',
  folderWorkspaceId: 'bot-ws'
}
vi.mock('@/lib/bot-catalog', () => ({
  readBots: () => [BOT],
  readBotsEnabled: () => true,
  subscribeToBotChanges: () => () => {}
}))
vi.mock('@/lib/bot-catalog-snapshot', () => ({ readBots: () => [BOT] }))

const WS = folderWorkspaceKey('bot-ws')

function chat(id: string, entityId: string, isPinned: boolean): Tab {
  return {
    id,
    entityId,
    groupId: 'g',
    worktreeId: WS,
    contentType: 'agent-session',
    label: id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0,
    executionHostId: 'local',
    isPinned
  }
}

let stop: (() => void) | null = null
afterEach(() => {
  stop?.()
  stop = null
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it("leaves a local bot's user-pinned side chat pinned beside its pinned Home", () => {
  const unpinTab = vi.fn()
  useAppStore.setState({
    workspaceSessionReady: true,
    unpinTab,
    unifiedTabsByWorktree: {
      [WS]: [chat('home', 'home-session', true), chat('side', 'side-session', true)]
    },
    groupsByWorktree: {
      [WS]: [{ id: 'g', worktreeId: WS, activeTabId: 'side', tabOrder: ['home', 'side'] }]
    }
  })

  stop = installBotHomeTabPlacement()

  expect(unpinTab).not.toHaveBeenCalled()
  expect(useAppStore.getState().unifiedTabsByWorktree[WS]?.map((tab) => tab.isPinned)).toEqual([
    true,
    true
  ])
})

it.each([
  ['shows the new Home where the old one was', 'side', 'new'],
  ['leaves a tab picked while there was no Home', 'other', 'other']
])('%s, without moving focus', async (_name, picked, expected) => {
  const tab = (id: string, entityId: string, groupId: string) => ({
    ...chat(id, entityId, false),
    groupId
  })
  const group = (id: string, activeTabId: string, tabOrder: string[]) => ({
    id,
    worktreeId: WS,
    activeTabId,
    tabOrder
  })
  const side = tab('side', 'side-session', 'left')
  const other = tab('other', 'other-session', 'left')
  const right = tab('right', 'right-session', 'right')
  useAppStore.setState({
    workspaceSessionReady: true,
    unifiedTabsByWorktree: {
      [WS]: [tab('home', 'home-session', 'left'), side, other, right]
    },
    groupsByWorktree: {
      [WS]: [group('left', 'home', ['home', 'side', 'other']), group('right', 'right', ['right'])]
    },
    activeGroupIdByWorktree: { [WS]: 'right' },
    layoutByWorktree: {
      [WS]: {
        type: 'split',
        direction: 'horizontal',
        first: { type: 'leaf', groupId: 'left' },
        second: { type: 'leaf', groupId: 'right' }
      }
    }
  })
  stop = installBotHomeTabPlacement()

  useAppStore.setState({
    unifiedTabsByWorktree: { [WS]: [side, other, right] },
    groupsByWorktree: {
      [WS]: [group('left', 'side', ['side', 'other']), group('right', 'right', ['right'])]
    }
  })
  BOT.chatSessionId = 'new-session'
  try {
    useAppStore.setState({
      unifiedTabsByWorktree: { [WS]: [side, other, right, tab('new', 'new-session', 'right')] },
      groupsByWorktree: {
        [WS]: [group('left', picked, ['side', 'other']), group('right', 'right', ['right', 'new'])]
      }
    })

    await Promise.resolve()
    // Main's next layout can list the new tab in the focused group again.
    useAppStore.setState({
      groupsByWorktree: {
        [WS]: [
          group('left', picked === 'side' ? 'side' : picked, ['side', 'other']),
          group('right', 'right', ['right', 'new'])
        ]
      },
      unifiedTabsByWorktree: { [WS]: [side, other, right, tab('new', 'new-session', 'right')] }
    })
    await Promise.resolve()
    const state = useAppStore.getState()
    expect(state.groupsByWorktree[WS]?.map((item) => item.activeTabId)).toEqual([expected, 'right'])
    expect(state.activeGroupIdByWorktree[WS]).toBe('right')
  } finally {
    BOT.chatSessionId = 'home-session'
  }
})
