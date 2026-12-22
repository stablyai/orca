import { describe, expect, it, vi } from 'vitest'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { projectAgentSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/agent-session-tabs-projection'
import type { Repo } from '../../../../shared/repository/repo-types'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { defaultAgentChatLabel } from '../../../../shared/agent-session/conversation-naming/agent-session-chat-label'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

const WORKTREE = 'repo-1::/wt/app'
const LEAF = '11111111-1111-4111-8111-111111111111'
const TERMINAL_TAB = `term-1::${LEAF}`
const [A, B, FORK] = ['chat-a', 'chat-b', 'chat-fork'].map((id) => `agent-session:${id}`)

function createRuntime(): OrcaRuntimeService {
  const repo: Repo = { id: 'repo-1', path: '/wt', displayName: 'wt', badgeColor: '', addedAt: 0 }
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({
      getRepo: (id) => (id === repo.id ? repo : undefined),
      getRepos: () => [repo]
    })
  )
  runtime.attachWindow(1)
  return runtime
}

/** The window's own publication: its terminal plus the group order it shows, and its active tab.
 *  The window lists no chat rows, so an active chat leaves no row active. */
async function publishWindowOrder(
  runtime: OrcaRuntimeService,
  tabOrder: string[],
  snapshotVersion: number,
  activeTab = 'term-1'
): Promise<void> {
  const terminalActive = activeTab === 'term-1'
  const snapshot: RuntimeMobileSessionTabsSnapshot = {
    worktree: WORKTREE,
    publicationEpoch: 'renderer-1',
    snapshotVersion,
    activeGroupId: 'group-1',
    activeTabId: terminalActive ? TERMINAL_TAB : null,
    activeTabType: terminalActive ? 'terminal' : null,
    tabGroups: [{ id: 'group-1', activeTabId: activeTab, tabOrder }],
    tabs: [
      {
        type: 'terminal',
        id: TERMINAL_TAB,
        parentTabId: 'term-1',
        leafId: LEAF,
        ptyId: 'pty-1',
        title: 'zsh',
        isActive: terminalActive
      }
    ]
  }
  await runtime.syncWindowGraph(1, {
    tabs: [
      { tabId: 'term-1', worktreeId: WORKTREE, title: 'zsh', activeLeafId: LEAF, layout: null }
    ],
    leaves: [
      {
        tabId: 'term-1',
        worktreeId: WORKTREE,
        leafId: LEAF,
        paneRuntimeId: 1,
        ptyId: 'pty-1',
        paneTitle: 'zsh'
      }
    ],
    mobileSessionTabs: [snapshot]
  })
}

function openChat(
  runtime: OrcaRuntimeService,
  sessionId: string,
  placement?: { afterTabId: string }
): void {
  runtime.projectStructuredAgentSessionTab({
    workspaceId: WORKTREE,
    sessionId,
    agent: 'claude',
    activate: false,
    placement
  })
}

function stored(runtime: OrcaRuntimeService) {
  const snapshot = runtime.mobileSessionTabsByWorktree.get(WORKTREE)
  const appended = snapshot?.tabs.flatMap((tab) =>
    tab.type === 'agent-session' && tab.appendToGroup ? [tab.id] : []
  )
  return { order: snapshot?.tabGroups?.flatMap((group) => group.tabOrder), appended }
}

describe('host-appended chat tab mark', () => {
  it('marks only unanchored chats and drops the mark once the window lists the chat', async () => {
    const runtime = createRuntime()
    const windowFrames: ReturnType<typeof stored>[] = []
    const unsubscribe = runtime.onMobileSessionTabsChanged(
      (frame) => {
        // The order the window's chat-scoped stream carries.
        const narrowed = projectAgentSessionTabsSnapshot(frame)
        windowFrames.push({
          order: narrowed.tabGroups?.flatMap((group) => group.tabOrder),
          appended: narrowed.tabs.flatMap((tab) =>
            tab.type === 'agent-session' && tab.appendToGroup ? [tab.id] : []
          )
        })
      },
      undefined,
      undefined,
      { scope: 'agent-sessions' }
    )
    try {
      await publishWindowOrder(runtime, [A, 'term-1'], 1)
      openChat(runtime, 'chat-a')
      await publishWindowOrder(runtime, [A, 'term-1'], 2)

      openChat(runtime, 'chat-fork', { afterTabId: A })
      openChat(runtime, 'chat-b')
      expect(stored(runtime)).toEqual({ order: [A, FORK, 'term-1', B], appended: [B] })
      // The window's chat-scoped order cannot tell B's append from the fork's anchor; the mark can.
      await vi.waitFor(() =>
        expect(windowFrames.at(-1)).toEqual({ order: [A, FORK, B], appended: [B] })
      )

      // A publication from before the window adopted B keeps the mark.
      await publishWindowOrder(runtime, [A, FORK, 'term-1'], 3)
      expect(stored(runtime)).toEqual({ order: [A, FORK, 'term-1', B], appended: [B] })

      // The user drags B; then its close is pending, so the window omits it.
      await publishWindowOrder(runtime, [A, B, FORK, 'term-1'], 4)
      await vi.waitFor(() => expect(windowFrames.at(-1)?.appended).toEqual([]))
      await publishWindowOrder(runtime, [A, FORK, 'term-1'], 5)
      // A failed close brings B back after A, where the user put it.
      expect(stored(runtime)).toEqual({ order: [A, B, FORK, 'term-1'], appended: [] })
    } finally {
      unsubscribe()
    }
  })

  it('drops the mark when a headless move reorders the chat', async () => {
    const runtime = createRuntime()
    await publishWindowOrder(runtime, ['term-1'], 1)
    openChat(runtime, 'chat-a')
    openChat(runtime, 'chat-b')
    expect(stored(runtime).appended).toEqual([A, B])

    await runtime.moveMobileSessionTab(`id:${WORKTREE}`, {
      kind: 'reorder',
      tabId: B,
      targetGroupId: 'group-1',
      tabOrder: [B, 'term-1', A]
    })
    expect(stored(runtime)).toEqual({ order: [B, 'term-1', A], appended: [] })
  })

  it('drops the mark only from the chat a headless split or group move places', async () => {
    const runtime = createRuntime()
    await publishWindowOrder(runtime, ['term-1'], 1)
    openChat(runtime, 'chat-a')
    openChat(runtime, 'chat-b')
    openChat(runtime, 'chat-c')
    const C = 'agent-session:chat-c'

    await runtime.moveMobileSessionTab(`id:${WORKTREE}`, {
      kind: 'split',
      tabId: C,
      targetGroupId: 'group-1',
      splitDirection: 'right'
    })
    expect(stored(runtime).appended).toEqual([A, B])

    const D = 'agent-session:chat-d'
    openChat(runtime, 'chat-d')
    const snapshot = runtime.mobileSessionTabsByWorktree.get(WORKTREE)
    const splitGroup = snapshot?.tabGroups?.find((group) => group.tabOrder.includes(C))
    if (!splitGroup) {
      throw new Error('split group missing')
    }
    expect(splitGroup.tabOrder).toEqual([C, D])
    expect(stored(runtime).appended).toEqual([A, B, D])

    await runtime.moveMobileSessionTab(`id:${WORKTREE}`, {
      kind: 'move-to-group',
      tabId: B,
      targetGroupId: splitGroup.id
    })
    // D shares B's new group but nothing placed it, so it keeps its mark.
    expect(stored(runtime).appended).toEqual([A, D])
  })
})

describe('the chat tab a workspace has active', () => {
  it('is the chat its window last published as its active tab', async () => {
    const runtime = createRuntime()
    await publishWindowOrder(runtime, ['term-1'], 1)
    openChat(runtime, 'chat-a')
    openChat(runtime, 'chat-b')
    const activeChats = () =>
      ['chat-a', 'chat-b'].filter((id) => runtime.isActiveStructuredAgentSessionTab(WORKTREE, id))

    await publishWindowOrder(runtime, [A, B, 'term-1'], 2, A)
    expect(activeChats()).toEqual(['chat-a'])
    await publishWindowOrder(runtime, [A, B, 'term-1'], 3, B)
    expect(activeChats()).toEqual(['chat-b'])
    await publishWindowOrder(runtime, [A, B, 'term-1'], 4)
    expect(activeChats()).toEqual([])
    expect(runtime.isActiveStructuredAgentSessionTab('repo-1::/wt/other', 'chat-a')).toBe(false)
  })
})

describe('harness switch refreshes the chat tab mark', () => {
  it('updates the tab agent and label when re-projected with a new harness', async () => {
    const runtime = createRuntime()
    await publishWindowOrder(runtime, ['term-1'], 1)
    openChat(runtime, 'chat-a') // agent: 'claude'
    const A = 'agent-session:chat-a'

    const before = runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs.find((tab) => tab.id === A)
    expect(before?.type === 'agent-session' && before.agent).toBe('claude')

    // A harness switch re-projects the same chat tab with the new agent.
    runtime.projectStructuredAgentSessionTab({
      workspaceId: WORKTREE,
      sessionId: 'chat-a',
      agent: 'codex',
      activate: false
    })

    const after = runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs.find((tab) => tab.id === A)
    expect(after?.type === 'agent-session' && after.agent).toBe('codex')
    expect(after?.type === 'agent-session' && after.title).toBe(defaultAgentChatLabel('codex'))
  })

  it('preserves a saved conversation name when the background projection refreshes the agent', async () => {
    const runtime = createRuntime()
    await publishWindowOrder(runtime, ['term-1'], 1)
    openChat(runtime, 'chat-a') // agent: 'claude'
    const A = 'agent-session:chat-a'
    const snapshot = runtime.mobileSessionTabsByWorktree.get(WORKTREE)
    if (!snapshot) throw new Error('snapshot missing')
    runtime.storeMobileSessionSnapshot(WORKTREE, {
      ...snapshot,
      snapshotVersion: snapshot.snapshotVersion + 1,
      tabs: snapshot.tabs.map((tab) =>
        tab.id === A && tab.type === 'agent-session' ? { ...tab, title: 'Design notes' } : tab
      )
    })

    runtime.projectStructuredAgentSessionTab({
      workspaceId: WORKTREE,
      sessionId: 'chat-a',
      agent: 'codex',
      activate: false
    })

    const after = runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs.find((tab) => tab.id === A)
    expect(after?.type === 'agent-session' && after.agent).toBe('codex')
    expect(after?.type === 'agent-session' && after.title).toBe('Design notes')
  })

  it('uses the live provider record rather than a stale captured agent', async () => {
    const runtime = createRuntime()
    await publishWindowOrder(runtime, ['term-1'], 1)
    openChat(runtime, 'chat-a') // stored agent: 'claude'
    const A = 'agent-session:chat-a'
    // The provider record already moved to codex while this publication captured claude.
    setStructuredAgentSessionHost({
      getSessionTabId: () => null,
      deps: {
        store: {
          getConversation: (sessionId: string) =>
            sessionId === 'chat-a' ? { provider: 'codex' } : null
        }
      }
    } as never)
    try {
      runtime.projectStructuredAgentSessionTab({
        workspaceId: WORKTREE,
        sessionId: 'chat-a',
        agent: 'claude',
        activate: false
      })
    } finally {
      setStructuredAgentSessionHost(null)
    }

    const after = runtime.mobileSessionTabsByWorktree.get(WORKTREE)?.tabs.find((tab) => tab.id === A)
    expect(after?.type === 'agent-session' && after.agent).toBe('codex')
    expect(after?.type === 'agent-session' && after.title).toBe(defaultAgentChatLabel('codex'))
  })
})
