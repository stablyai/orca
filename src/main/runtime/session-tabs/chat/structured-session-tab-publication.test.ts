import { describe, expect, it, vi } from 'vitest'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { projectAgentSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/agent-session-tabs-projection'
import type { Repo } from '../../../../shared/repository/repo-types'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'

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

/** The window's own publication: its terminal plus the group order it shows. */
async function publishWindowOrder(
  runtime: OrcaRuntimeService,
  tabOrder: string[],
  snapshotVersion: number
): Promise<void> {
  const snapshot: RuntimeMobileSessionTabsSnapshot = {
    worktree: WORKTREE,
    publicationEpoch: 'renderer-1',
    snapshotVersion,
    activeGroupId: 'group-1',
    activeTabId: TERMINAL_TAB,
    activeTabType: 'terminal',
    tabGroups: [{ id: 'group-1', activeTabId: 'term-1', tabOrder }],
    tabs: [
      {
        type: 'terminal',
        id: TERMINAL_TAB,
        parentTabId: 'term-1',
        leafId: LEAF,
        ptyId: 'pty-1',
        title: 'zsh',
        isActive: true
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

  it('attaches replacesSetupTabId once to the first activated chat and drops it after window placement', async () => {
    const runtime = createRuntime()
    await publishWindowOrder(runtime, ['setup-tab-1'], 1)
    runtime.initialSetupTabIdByWorktree.set(WORKTREE, 'setup-tab-1')

    openChat(runtime, 'chat-a')
    expect(runtime.initialSetupTabIdByWorktree.get(WORKTREE)).toBe('setup-tab-1')

    // Reset snapshot to only setup-tab-1 before testing the first activated chat.
    await publishWindowOrder(runtime, ['term-1'], 2)
    runtime.mobileSessionTabsByWorktree.set(WORKTREE, {
      ...runtime.mobileSessionTabsByWorktree.get(WORKTREE)!,
      tabs: runtime.mobileSessionTabsByWorktree
        .get(WORKTREE)!
        .tabs.filter((tab) => tab.type !== 'agent-session')
    })

    runtime.projectStructuredAgentSessionTab({
      workspaceId: WORKTREE,
      sessionId: 'chat-a',
      agent: 'claude',
      activate: true
    })
    const chatATab = runtime.mobileSessionTabsByWorktree
      .get(WORKTREE)
      ?.tabs.find((tab) => tab.id === A)
    expect(chatATab?.type === 'agent-session' ? chatATab.replacesSetupTabId : undefined).toBe(
      'setup-tab-1'
    )
    expect(runtime.initialSetupTabIdByWorktree.has(WORKTREE)).toBe(false)

    // Second activated chat does not inherit the mark.
    runtime.projectStructuredAgentSessionTab({
      workspaceId: WORKTREE,
      sessionId: 'chat-b',
      agent: 'claude',
      activate: true
    })
    const chatBTab = runtime.mobileSessionTabsByWorktree
      .get(WORKTREE)
      ?.tabs.find((tab) => tab.id === B)
    expect(
      chatBTab?.type === 'agent-session' ? chatBTab.replacesSetupTabId : undefined
    ).toBeUndefined()

    // Once the window publishes the placed chat, the host drops replacesSetupTabId.
    await publishWindowOrder(runtime, ['term-1', A], 3)
    const afterPlace = runtime.mobileSessionTabsByWorktree
      .get(WORKTREE)
      ?.tabs.find((tab) => tab.id === A)
    expect(
      afterPlace?.type === 'agent-session' ? afterPlace.replacesSetupTabId : undefined
    ).toBeUndefined()
  })
})
