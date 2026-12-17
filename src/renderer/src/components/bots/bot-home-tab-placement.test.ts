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
vi.mock('@/lib/bot-catalog-read', () => ({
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
