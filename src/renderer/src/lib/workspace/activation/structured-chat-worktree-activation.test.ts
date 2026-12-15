import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { useAppStore } from '@/store'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { activateAndRevealWorktreeWithOutcome } from './worktree-activation'

const REPO_ID = 'repo-1'
const WORKTREE_ID = `${REPO_ID}::/tmp/wt`
const TERMINAL_TAB_ID = 'term-1'
const CHAT_TAB_ID = 'structured-agent-session-chat-1'
const GROUP_ID = 'group-1'

function seededTabs(includeTerminal: boolean, includeChat: boolean): Tab[] {
  const terminal: Tab = {
    id: TERMINAL_TAB_ID,
    entityId: TERMINAL_TAB_ID,
    groupId: GROUP_ID,
    worktreeId: WORKTREE_ID,
    contentType: 'terminal',
    label: 'Terminal 1',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
  const chat: Tab = {
    id: CHAT_TAB_ID,
    entityId: 'chat-1',
    groupId: GROUP_ID,
    worktreeId: WORKTREE_ID,
    contentType: 'agent-session',
    label: 'OpenCode',
    customLabel: null,
    color: null,
    sortOrder: 1,
    createdAt: 2
  }
  return [...(includeTerminal ? [terminal] : []), ...(includeChat ? [chat] : [])]
}

function seedWorktree(options: {
  includeChat: boolean
  includeTerminal?: boolean
  everActivated?: boolean
  activeTabIdByWorktree?: string
}): void {
  const includeTerminal = options.includeTerminal !== false
  const tabs = seededTabs(includeTerminal, options.includeChat)
  const activeTabId = includeTerminal ? TERMINAL_TAB_ID : (tabs[0]?.id ?? null)
  useAppStore.setState({
    activeView: 'terminal',
    activeRepoId: REPO_ID,
    activeWorktreeId: null,
    worktreesByRepo: { [REPO_ID]: [makeWorktree({ id: WORKTREE_ID, repoId: REPO_ID })] },
    tabsByWorktree: {
      [WORKTREE_ID]: includeTerminal
        ? [makeTab({ id: TERMINAL_TAB_ID, worktreeId: WORKTREE_ID, ptyId: 'pty-1' })]
        : []
    },
    ptyIdsByTabId: includeTerminal ? { [TERMINAL_TAB_ID]: ['pty-1'] } : {},
    terminalLayoutsByTabId: {},
    unifiedTabsByWorktree: { [WORKTREE_ID]: tabs },
    groupsByWorktree: {
      [WORKTREE_ID]: [
        {
          id: GROUP_ID,
          worktreeId: WORKTREE_ID,
          activeTabId,
          tabOrder: tabs.map((tab) => tab.id)
        }
      ]
    },
    layoutByWorktree: { [WORKTREE_ID]: { type: 'leaf', groupId: GROUP_ID } },
    activeGroupIdByWorktree: { [WORKTREE_ID]: GROUP_ID },
    activeTabIdByWorktree: options.activeTabIdByWorktree
      ? { [WORKTREE_ID]: options.activeTabIdByWorktree }
      : {},
    activeTabTypeByWorktree: {},
    everActivatedWorktreeIds: new Set(options.everActivated ? [WORKTREE_ID] : []),
    revealWorktreeInSidebar: vi.fn()
  })
}

describe('worktree activation with a running structured chat', () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true)
  })
  afterEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  it('focuses the chat over an auto-seeded terminal in a fresh structured worktree', () => {
    seedWorktree({ includeChat: true })

    const outcome = activateAndRevealWorktreeWithOutcome(WORKTREE_ID, {
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })

    expect(outcome).toHaveProperty('opened')
    const state = useAppStore.getState()
    expect(state.activeWorktreeId).toBe(WORKTREE_ID)
    expect(state.activeTabType).toBe('agent-session')
    expect(state.groupsByWorktree[WORKTREE_ID]?.[0]?.activeTabId).toBe(CHAT_TAB_ID)
    expect(state.tabsByWorktree[WORKTREE_ID]).toHaveLength(1)
  })

  it('opens a structured worktree without seeding a shell terminal', () => {
    seedWorktree({ includeChat: true, includeTerminal: false })

    activateAndRevealWorktreeWithOutcome(WORKTREE_ID, {
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })

    const state = useAppStore.getState()
    expect(state.activeTabType).toBe('agent-session')
    expect(state.groupsByWorktree[WORKTREE_ID]?.[0]?.activeTabId).toBe(CHAT_TAB_ID)
    expect(state.tabsByWorktree[WORKTREE_ID]).toEqual([])
  })

  it('keeps the default terminal for a common worktree without a structured chat', () => {
    seedWorktree({ includeChat: false })

    activateAndRevealWorktreeWithOutcome(WORKTREE_ID, {
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })

    const state = useAppStore.getState()
    expect(state.activeTabType).toBe('terminal')
    expect(state.activeTabId).toBe(TERMINAL_TAB_ID)
    expect(state.groupsByWorktree[WORKTREE_ID]?.[0]?.activeTabId).toBe(TERMINAL_TAB_ID)
    expect(state.tabsByWorktree[WORKTREE_ID]).toHaveLength(1)
  })

  it('respects the active tab the user already chose', () => {
    seedWorktree({
      includeChat: true,
      everActivated: true,
      activeTabIdByWorktree: TERMINAL_TAB_ID
    })

    activateAndRevealWorktreeWithOutcome(WORKTREE_ID, {
      executionHostId: LOCAL_EXECUTION_HOST_ID
    })

    const state = useAppStore.getState()
    expect(state.activeTabType).toBe('terminal')
    expect(state.groupsByWorktree[WORKTREE_ID]?.[0]?.activeTabId).toBe(TERMINAL_TAB_ID)
  })
})
