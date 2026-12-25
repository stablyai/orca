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
let botsEnabled = true
vi.mock('@/lib/bot-catalog', () => ({
  readBots: () => [BOT],
  readBotsEnabled: () => botsEnabled,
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
  botsEnabled = true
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

type Shown = { left?: string; right?: string; inRight?: string }

/** A split with Home shown on the left and focus on the right; `show` publishes the next layout,
 *  with `home` (a tab named for its session) listed on the left unless `inRight` holds it. */
function homeSplit() {
  const tab = (id: string, entityId: string, groupId: string) => ({
    ...chat(id, entityId, false),
    groupId
  })
  const show = ({ left = 'side', right = 'right', inRight }: Shown, home?: string): void => {
    const homeTab = home ? [tab(home, `${home}-session`, inRight ? 'right' : 'left')] : []
    const lead = home && !inRight ? [home, 'side', 'other'] : ['side', 'other']
    const second = home && inRight ? ['right', home] : ['right']
    useAppStore.setState({
      unifiedTabsByWorktree: {
        [WS]: [
          ...homeTab,
          tab('side', 'side-session', 'left'),
          tab('other', 'other-session', 'left'),
          tab('right', 'right-session', 'right')
        ]
      },
      groupsByWorktree: {
        [WS]: [
          { id: 'left', worktreeId: WS, activeTabId: left, tabOrder: lead },
          { id: 'right', worktreeId: WS, activeTabId: right, tabOrder: second }
        ]
      }
    })
  }
  useAppStore.setState({
    workspaceSessionReady: true,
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
  show({ left: 'home' }, 'home')
  stop = installBotHomeTabPlacement()
  return show
}

const leftShows = () => useAppStore.getState().groupsByWorktree[WS]?.[0]?.activeTabId

async function replaced(run: (show: ReturnType<typeof homeSplit>) => void | Promise<void>) {
  const show = homeSplit()
  show({})
  BOT.chatSessionId = 'new-session'
  try {
    await run(show)
    await Promise.resolve()
  } finally {
    BOT.chatSessionId = 'home-session'
  }
}

it('shows the new Home where the old one was, without moving focus', () =>
  replaced(async (show) => {
    show({ inRight: 'new' }, 'new')
    await Promise.resolve()
    expect(leftShows()).toBe('new')
    // Main's next layout can list the new tab in the focused group again.
    show({ inRight: 'new' }, 'new')
    await Promise.resolve()
    expect(leftShows()).toBe('new')
    expect(useAppStore.getState().activeGroupIdByWorktree[WS]).toBe('right')
  }))

it('leaves a group whose selection changed while there was no Home, even back again', () =>
  replaced(async (show) => {
    show({ left: 'other' })
    show({ left: 'side' })
    show({ inRight: 'new' }, 'new')
    await Promise.resolve()
    expect(leftShows()).toBe('side')
  }))

it('leaves a group picked from while bots were off, even back again', () =>
  replaced(async (show) => {
    botsEnabled = false
    show({ left: 'other' })
    show({ left: 'side' })
    botsEnabled = true
    show({ inRight: 'new' }, 'new')
    await Promise.resolve()
    expect(leftShows()).toBe('side')
  }))

it('keeps a tab picked between the new Home arriving and being selected', () =>
  replaced((show) => {
    show({ inRight: 'new' }, 'new')
    show({ left: 'other' }, 'new')
  }).then(() => expect(leftShows()).toBe('other')))

it('changes no group when the same Home is closed and opened again', async () => {
  const show = homeSplit()
  show({})
  show({}, 'home')
  await Promise.resolve()
  expect(leftShows()).toBe('side')
})

it('changes no group when Home was moved to another split and comes back', async () => {
  const show = homeSplit()
  show({ right: 'home', inRight: 'home' }, 'home')
  show({}, 'home')
  await Promise.resolve()
  expect(leftShows()).toBe('side')
})
