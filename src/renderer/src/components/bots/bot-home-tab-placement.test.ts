import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { botHomeTabMove, installBotHomeTabPlacement } from './bot-home-tab-placement'

const BOT = {
  id: 'bot',
  hostId: 'local' as const,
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

function chat(id: string, entityId: string, isPinned: boolean, groupId = 'g'): Tab {
  return {
    id,
    entityId,
    groupId,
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

it('keeps Home first in the split it was dragged to instead of returning it to the top-left group', () => {
  const state = {
    unifiedTabsByWorktree: {
      [WS]: [
        chat('side', 'side-session', false, 'left'),
        chat('other', 'other-session', false, 'right'),
        chat('home', 'home-session', true, 'right')
      ]
    },
    groupsByWorktree: {
      [WS]: [
        { id: 'left', worktreeId: WS, activeTabId: 'side', tabOrder: ['side'] },
        { id: 'right', worktreeId: WS, activeTabId: 'home', tabOrder: ['other', 'home'] }
      ]
    },
    layoutByWorktree: {
      [WS]: {
        type: 'split' as const,
        direction: 'horizontal' as const,
        first: { type: 'leaf' as const, groupId: 'left' },
        second: { type: 'leaf' as const, groupId: 'right' }
      }
    }
  }

  expect(botHomeTabMove(state, WS, BOT)).toEqual({
    kind: 'order',
    groupId: 'right',
    tabOrder: ['home', 'other']
  })
})
