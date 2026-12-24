import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { useAppStore } from '@/store/index'
import { activateTabNumberShortcut, resolveTabNumberShortcutTarget } from './tab-number-shortcuts'

const rpc = vi.hoisted(() => vi.fn<(...args: unknown[]) => Promise<unknown>>())

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (...args: unknown[]) => rpc(...args)
}))

const WORKTREE = 'folder:bot-home'

function chatTab(id: string, entityId: string): Tab {
  return {
    id,
    entityId,
    groupId: 'group',
    worktreeId: WORKTREE,
    executionHostId: 'local',
    contentType: 'agent-session',
    label: id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
}

// Stored order holds two side chats ahead of Home, as after a restore or a newly opened tab.
const state = {
  activeView: 'terminal' as const,
  activeWorktreeId: WORKTREE,
  activeGroupIdByWorktree: { [WORKTREE]: 'group' },
  groupsByWorktree: {
    [WORKTREE]: [
      {
        id: 'group',
        worktreeId: WORKTREE,
        activeTabId: 'side-a',
        tabOrder: ['side-a', 'side-b', 'home']
      }
    ]
  },
  unifiedTabsByWorktree: {
    [WORKTREE]: [
      chatTab('side-a', 'side-a-chat'),
      chatTab('side-b', 'side-b-chat'),
      chatTab('home', 'home-chat')
    ]
  },
  repos: [],
  settings: null,
  worktreesByRepo: {}
}

describe('resolveTabNumberShortcutTarget', () => {
  it("counts a bot's Home first, as its tab bar shows it", () => {
    const homeBot = (): { chatSessionId: string } => ({ chatSessionId: 'home-chat' })
    // Called per chat with its own host, as the tab bar asks.
    expect(resolveTabNumberShortcutTarget(state, 0, homeBot)?.id).toBe('home')
    expect(resolveTabNumberShortcutTarget(state, 1, homeBot)?.id).toBe('side-a')
  })

  it('keeps the stored order off a bot page', () => {
    expect(resolveTabNumberShortcutTarget(state, 0, () => null)?.id).toBe('side-a')
  })

  it('targets the focused workspace over a hidden active one, as the floating panel does', () => {
    const otherView = {
      ...state,
      activeView: 'settings' as const,
      activeWorktreeId: 'repo::/other'
    }
    expect(resolveTabNumberShortcutTarget(otherView, 0, () => null)).toBeNull()
    expect(resolveTabNumberShortcutTarget(otherView, 1, () => null, WORKTREE)?.id).toBe('side-b')
  })
  it('skips the tabs of a collapsed folder', () => {
    const grouped = {
      ...state,
      groupsByWorktree: {
        [WORKTREE]: [
          {
            ...state.groupsByWorktree[WORKTREE][0]!,
            activeTabId: 'home',
            folders: [
              { id: 'f1', name: 'One', collapsed: true, tabIds: ['side-a', 'side-b'] },
              { id: 'f2', name: 'Two', tabIds: ['home'] }
            ]
          }
        ]
      }
    }
    expect(resolveTabNumberShortcutTarget(grouped, 0, () => null)?.id).toBe('home')
    expect(resolveTabNumberShortcutTarget(grouped, 1, () => null)).toBeNull()
  })
})

describe('activateTabNumberShortcut', () => {
  beforeEach(() => {
    rpc.mockReset().mockResolvedValue({})
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  it('shows the numbered agent-session tab as the active chat, not an editor', () => {
    const worktreeId = 'wt-chats'
    useAppStore.setState({ activeView: 'terminal', activeWorktreeId: worktreeId })
    useAppStore.getState().createUnifiedTab(worktreeId, 'agent-session', {
      entityId: 'chat-a',
      label: 'A',
      activate: false
    })
    const second = useAppStore.getState().createUnifiedTab(worktreeId, 'agent-session', {
      entityId: 'chat-b',
      label: 'B',
      activate: false
    })

    expect(activateTabNumberShortcut(1)).toBe(true)

    const state = useAppStore.getState()
    expect(state.groupsByWorktree[worktreeId]?.[0]?.activeTabId).toBe(second.id)
    expect(state.activeTabTypeByWorktree[worktreeId]).toBe('agent-session')
    expect(state.activeTabType).toBe('agent-session')
    expect(rpc).toHaveBeenCalledWith(
      expect.anything(),
      'session.tabs.activate',
      expect.objectContaining({ tabId: 'agent-session:chat-b' })
    )
  })
})
