import { describe, expect, it, vi } from 'vitest'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { projectAgentSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/agent-session-tabs-projection'
import type { Repo } from '../../../../shared/repository/repo-types'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { beginCreatedWorkspaceLaunch } from '../../../agent-launch/agent-launch-created-workspace'
import { provisionWorktreeTerminals } from '../../workspaces/startup/runtime-worktree-terminal-provisioning'
import { resolveInitialSetupTabOwner } from '../../workspaces/startup/initial-setup-tab-reservation'

class ProvisioningTestRuntime extends OrcaRuntimeService {
  provisioningHost() {
    return this.getWorktreeTerminalProvisioningHost()
  }
}

const WORKTREE = 'repo-1::/wt/app'
const LEAF = '11111111-1111-4111-8111-111111111111'
const TERMINAL_TAB = `term-1::${LEAF}`
const [A, B, FORK] = ['chat-a', 'chat-b', 'chat-fork'].map((id) => `agent-session:${id}`)

function createRuntime(): ProvisioningTestRuntime {
  const repo: Repo = { id: 'repo-1', path: '/wt', displayName: 'wt', badgeColor: '', addedAt: 0 }
  const runtime = new ProvisioningTestRuntime(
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

  it('binds reserved Setup replacement to its agent-launch or paired-create owner across provisioning and publication', async () => {
    const runtime = createRuntime()
    const createdPaneTabIds: string[] = []
    const baseHost = runtime.provisioningHost()
    const provisioningHost = {
      ...baseHost,
      canSpawn: () => true,
      createTerminal: async (
        _selector: string,
        opts: Parameters<typeof baseHost.createTerminal>[1]
      ) => {
        if (opts.tabId) {
          createdPaneTabIds.push(opts.tabId)
        }
        return {
          handle: `term-${createdPaneTabIds.length}`,
          tabId: opts.tabId ?? 'fallback',
          paneKey: `${opts.tabId ?? 'fallback'}::${opts.leafId ?? LEAF}`,
          ptyId: `pty-${createdPaneTabIds.length}`
        }
      },
      getPtyId: () => undefined
    }

    // 1. agent-launch owner: unrelated chat cannot steal reservation; eligible() refusal preserves it; matching launchId consumes it.
    const launch = beginCreatedWorkspaceLaunch(runtime, 'claude')
    launch.onWorkspaceCreated(WORKTREE)
    await provisionWorktreeTerminals(provisioningHost, {
      worktreeSelector: `id:${WORKTREE}`,
      worktreeId: WORKTREE,
      worktreePath: '/wt/app',
      setup: { runnerScriptPath: '/tmp/setup.sh', envVars: {} },
      hasStartupTerminal: false,
      callerProvidesSurface: true,
      initialSetupOwner: resolveInitialSetupTabOwner({ promisedAgentChat: true }),
      setupCommandPlatform: 'posix'
    })
    const launchSetupTabId = createdPaneTabIds[0]
    expect(launchSetupTabId).toBeDefined()

    // Unrelated chat during wait-for-setup does not claim the agent-launch reservation.
    runtime.projectStructuredAgentSessionTab({
      workspaceId: WORKTREE,
      sessionId: 'chat-b',
      agent: 'claude',
      activate: true,
      creatorDeviceId: 'other-device'
    })
    const bystander = runtime.mobileSessionTabsByWorktree
      .get(WORKTREE)
      ?.tabs.find((tab) => tab.id === B)
    expect(bystander?.type === 'agent-session' ? bystander.replacesSetupTabId : undefined).toBe(
      undefined
    )
    expect(runtime.initialSetupTabByWorktree.get(WORKTREE)?.tabId).toBe(launchSetupTabId)

    // Launch release clears an unconsumed reservation on cancel/failure.
    launch.release()
    expect(runtime.initialSetupTabByWorktree.has(WORKTREE)).toBe(false)

    // Fresh workspace for positive launch claim, eligible() rejection preservation, and consumption.
    const wt2 = 'repo-1::/wt/app-2'
    const launch2 = beginCreatedWorkspaceLaunch(runtime, 'claude')
    launch2.onWorkspaceCreated(wt2)
    await provisionWorktreeTerminals(provisioningHost, {
      worktreeSelector: `id:${wt2}`,
      worktreeId: wt2,
      worktreePath: '/wt/app-2',
      setup: { runnerScriptPath: '/tmp/setup.sh', envVars: {} },
      hasStartupTerminal: false,
      callerProvidesSurface: true,
      initialSetupOwner: resolveInitialSetupTabOwner({ promisedAgentChat: true }),
      setupCommandPlatform: 'posix'
    })
    const launch2SetupTabId = createdPaneTabIds[1]
    expect(() =>
      runtime.projectStructuredAgentSessionTab({
        workspaceId: wt2,
        sessionId: 'chat-a',
        agent: 'claude',
        activate: true,
        initialSetupLaunchId: launch2.launchId,
        eligible: () => false
      })
    ).toThrow('Chat tab publication was superseded')
    expect(runtime.initialSetupTabByWorktree.get(wt2)?.tabId).toBe(launch2SetupTabId)

    runtime.projectStructuredAgentSessionTab({
      workspaceId: wt2,
      sessionId: 'chat-a',
      agent: 'claude',
      activate: true,
      initialSetupLaunchId: launch2.launchId
    })
    const launchChat = runtime.mobileSessionTabsByWorktree
      .get(wt2)
      ?.tabs.find((tab) => tab.id === A)
    expect(launchChat?.type === 'agent-session' ? launchChat.replacesSetupTabId : undefined).toBe(
      launch2SetupTabId
    )
    expect(runtime.initialSetupTabByWorktree.has(wt2)).toBe(false)

    // 2. workspace-creation 2-RPC owner: same-device separate New Chat (no workspaceCreationId) cannot steal it;
    // paired folder create (`promisedAgentChat: true` without live agent.launch) binds to creationId + creatorDeviceId.
    const wt3 = 'repo-1::/wt/app-3'
    await provisionWorktreeTerminals(provisioningHost, {
      worktreeSelector: `id:${wt3}`,
      worktreeId: wt3,
      worktreePath: '/wt/app-3',
      setup: { runnerScriptPath: '/tmp/setup.sh', envVars: {} },
      hasStartupTerminal: false,
      callerProvidesSurface: true,
      initialSetupOwner: resolveInitialSetupTabOwner({
        createdWithAgent: 'claude',
        creationId: 'create-3',
        creatorProvenance: { kind: 'paired-device', deviceId: 'dev-a' }
      }),
      setupCommandPlatform: 'posix'
    })
    runtime.projectStructuredAgentSessionTab({
      workspaceId: wt3,
      sessionId: 'chat-b',
      agent: 'claude',
      activate: true,
      creatorDeviceId: 'dev-a'
    })
    const separateNewChat = runtime.mobileSessionTabsByWorktree
      .get(wt3)
      ?.tabs.find((tab) => tab.id === B)
    expect(
      separateNewChat?.type === 'agent-session' ? separateNewChat.replacesSetupTabId : undefined
    ).toBe(undefined)
    // Unrelated chat must not discard the reservation before the matching create claims it.
    expect(runtime.initialSetupTabByWorktree.get(wt3)?.kind).toBe('workspace-creation')

    // Paired folder create (`promisedAgentChat: true`, no live agent.launch) reserves by creationId + deviceId,
    // rejects mismatched device, claims on matching workspaceCreationId, and clears on window listing.
    const runtime4 = createRuntime()
    const host4 = runtime4.provisioningHost()
    const wt4Tabs: string[] = []
    await provisionWorktreeTerminals(
      {
        ...host4,
        canSpawn: () => true,
        createTerminal: async (_selector, opts) => {
          if (opts.tabId) {
            wt4Tabs.push(opts.tabId)
          }
          return {
            handle: 'term-4',
            tabId: opts.tabId ?? 'fallback',
            paneKey: `${opts.tabId ?? 'fallback'}::${opts.leafId ?? LEAF}`,
            ptyId: 'pty-4'
          }
        },
        getPtyId: () => undefined
      },
      {
        worktreeSelector: `id:${WORKTREE}`,
        worktreeId: WORKTREE,
        worktreePath: '/wt/app',
        setup: { runnerScriptPath: '/tmp/setup.sh', envVars: {} },
        hasStartupTerminal: false,
        callerProvidesSurface: true,
        initialSetupOwner: resolveInitialSetupTabOwner({
          promisedAgentChat: true,
          createdWithAgent: 'claude',
          creationId: 'create-4',
          creatorProvenance: { kind: 'paired-device', deviceId: 'dev-a' }
        }),
        setupCommandPlatform: 'posix'
      }
    )
    runtime4.projectStructuredAgentSessionTab({
      workspaceId: WORKTREE,
      sessionId: 'chat-a',
      agent: 'claude',
      activate: true,
      creatorDeviceId: 'dev-a',
      workspaceCreationId: 'create-4'
    })
    const claimed = runtime4.mobileSessionTabsByWorktree
      .get(WORKTREE)
      ?.tabs.find((tab) => tab.id === A)
    expect(claimed?.type === 'agent-session' ? claimed.replacesSetupTabId : undefined).toBe(
      wt4Tabs[0]
    )
    await publishWindowOrder(runtime4, ['term-1', A], 1)
    const afterPlace = runtime4.mobileSessionTabsByWorktree
      .get(WORKTREE)
      ?.tabs.find((tab) => tab.id === A)
    expect(afterPlace?.type === 'agent-session' ? afterPlace.replacesSetupTabId : undefined).toBe(
      undefined
    )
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
