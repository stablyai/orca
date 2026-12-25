import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { activateAndRevealWorktreeWithOutcome } from './worktree-activation'

const REPO_ID = 'repo-1'
const WORKTREE_ID = `${REPO_ID}::/tmp/wt`
const SHELL_TAB_ID = 'term-1'
const CHAT_TAB_ID = 'structured-agent-session-chat-1'
const CHAT_GROUP_ID = 'group-1'

type ShellOptions = NonNullable<Parameters<ReturnType<typeof useAppStore.getState>['createTab']>[3]>

/** Creates the shell as the background terminal reveal does, which also marks it active. */
function seedBackgroundShell(options?: Pick<ShellOptions, 'launchAgent'>): void {
  useAppStore.getState().createTab(WORKTREE_ID, undefined, undefined, {
    id: SHELL_TAB_ID,
    initialPtyId: 'pty-1',
    activate: false,
    recordInteraction: false,
    ...options
  })
}

function publishBackgroundChat(): void {
  useAppStore.setState((state) => {
    const [group] = state.groupsByWorktree[WORKTREE_ID] ?? []
    const groupId = group?.id ?? CHAT_GROUP_ID
    const chat: Tab = {
      id: CHAT_TAB_ID,
      entityId: 'chat-1',
      groupId,
      worktreeId: WORKTREE_ID,
      contentType: 'agent-session',
      label: 'OpenCode',
      customLabel: null,
      color: null,
      sortOrder: 1,
      createdAt: 2
    }
    return {
      unifiedTabsByWorktree: {
        [WORKTREE_ID]: [...(state.unifiedTabsByWorktree[WORKTREE_ID] ?? []), chat]
      },
      groupsByWorktree: {
        [WORKTREE_ID]: [
          {
            id: groupId,
            worktreeId: WORKTREE_ID,
            activeTabId: group?.activeTabId ?? null,
            tabOrder: [...(group?.tabOrder ?? []), CHAT_TAB_ID]
          }
        ]
      },
      layoutByWorktree: { [WORKTREE_ID]: { type: 'leaf', groupId } },
      activeGroupIdByWorktree: { [WORKTREE_ID]: groupId }
    }
  })
}

function openWorktree(): void {
  const outcome = activateAndRevealWorktreeWithOutcome(WORKTREE_ID, {
    executionHostId: LOCAL_EXECUTION_HOST_ID
  })
  expect(outcome).toHaveProperty('opened')
}

function shownSurface(): { type: string; tabId: string | null | undefined } {
  const state = useAppStore.getState()
  return {
    type: state.activeTabType,
    tabId: state.groupsByWorktree[WORKTREE_ID]?.[0]?.activeTabId
  }
}

describe('worktree activation with a running structured chat', () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true)
    useAppStore.setState({
      activeView: 'terminal',
      activeRepoId: REPO_ID,
      worktreesByRepo: {
        [REPO_ID]: [
          makeWorktree({ id: WORKTREE_ID, repoId: REPO_ID, hostId: LOCAL_EXECUTION_HOST_ID })
        ]
      },
      revealWorktreeInSidebar: vi.fn()
    })
  })
  afterEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  it('opens an unvisited worktree on the chat, not the background shell', () => {
    seedBackgroundShell()
    publishBackgroundChat()
    expect(useAppStore.getState().activeTabIdByWorktree[WORKTREE_ID]).toBe(SHELL_TAB_ID)

    openWorktree()

    expect(shownSurface()).toEqual({ type: 'agent-session', tabId: CHAT_TAB_ID })
    expect(useAppStore.getState().tabsByWorktree[WORKTREE_ID]).toHaveLength(1)
  })

  it('opens a chat-only worktree without seeding a shell', () => {
    publishBackgroundChat()

    openWorktree()

    expect(shownSurface()).toEqual({ type: 'agent-session', tabId: CHAT_TAB_ID })
    expect(useAppStore.getState().tabsByWorktree[WORKTREE_ID] ?? []).toEqual([])
  })

  it('keeps the terminal of an agent the worktree was created with', () => {
    seedBackgroundShell({ launchAgent: 'claude' })
    publishBackgroundChat()

    openWorktree()

    expect(shownSurface()).toEqual({ type: 'terminal', tabId: SHELL_TAB_ID })
  })

  it('keeps the shell of a worktree visited before a restart', () => {
    seedBackgroundShell()
    publishBackgroundChat()
    useAppStore.setState({
      lastVisitedAtByWorktreeId: { [`${LOCAL_EXECUTION_HOST_ID}|${WORKTREE_ID}`]: 1 }
    })

    openWorktree()

    expect(shownSurface()).toEqual({ type: 'terminal', tabId: SHELL_TAB_ID })
  })

  it('keeps the shell of a worktree already opened in this window', () => {
    seedBackgroundShell()
    openWorktree()
    useAppStore.setState({ activeWorktreeId: null })
    publishBackgroundChat()

    openWorktree()

    expect(shownSurface()).toEqual({ type: 'terminal', tabId: SHELL_TAB_ID })
  })
})
