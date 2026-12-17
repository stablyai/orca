// @vitest-environment happy-dom
// Switching a teammate's window to the owner's view on a shared host renders the owner's workspace
// through the teammate-view path while keeping the teammate's Projects list, repo/worktree store,
// runtime status map, clientEvents subscriptions, activity-mark seeds, and reload state completely
// free of teammate-view host entries.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { installSharedBotHostCatalog } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { registerRuntimeClientIpcBridge } from '@/hooks/ipc-events/runtime-events/runtime-client-ipc-bridge'
import {
  getReachableRuntimeEnvironmentIds,
  getRuntimeClientEventEnvironmentIds,
  pickRuntimeEnvironmentSyncState
} from '@/hooks/ipc-events/runtime-events/runtime-environment-subscription-selection'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { runtimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-host-status-entry'
import { resolveTerminalTabActivityStatus } from '@/components/tab-bar/terminal-tabs/terminal-tab-activity-status'
import { selectLiveAgentStatusEntriesForWorktree } from '@/components/sidebar/workspace-card/activity/worktree-agent-row-selectors'
import { selectWorktreeActivityStatus } from '@/components/sidebar/workspace-card/activity/use-worktree-activity-status'
import { formatStateCount } from '@/components/sidebar/workspace-card/activity/worktree-card-agent-summary'
import { useWebSessionTabsSync } from '@/runtime/web-session-tabs-sync/use-web-session-tabs-sync'
import { resetWebSessionTabsSyncTestState } from '@/runtime/web-session-tabs-sync/testing/web-session-tabs-sync.test-fixture'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { ensureRuntimeEnvironmentCompatible } from '@/runtime/rpc/compatibility/runtime-compatibility-probe'
import { endTeammateView, viewTeammateWorkspace } from './teammate-view-owner'
import { withTeammateViewGlobalsRouted } from '@/lib/workspace/persistence/workspace-session-view-routing'
import { buildExecutionHostRegistry } from '../../../../shared/execution-host/execution-host-registry'
import {
  indexHiddenProjects,
  isRepoHiddenFromProjects
} from '../../../../shared/project/catalog/hidden-projects'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../shared/remote-runtime/protocol/protocol-version'
import {
  BOTS_SHARE_OWNER_VIEW_CAPABILITY,
  BOTS_SHARE_TEAMMATE_VIEWS_CAPABILITY
} from '../../../../shared/bot-runtime-capabilities'
import {
  OWNER_VIEW_ACCOUNT,
  personWorkspaceKey
} from '../../../../shared/workspace/identity/person-workspace-key'
import {
  teammateViewHostId,
  teammateViewOwner
} from '../../../../shared/workspace/identity/teammate-view-owner-name'
import { toRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import type { Bot } from '../../../../shared/bot-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import type { RuntimeHostStatusSnapshot } from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

const SHARE_ENV_ID = '359e6958-062e-434e-ac1b-9f7932b2cea4'
const SHARE_HOST_ID = `runtime:${SHARE_ENV_ID}` as const
const FOLDER_ID = '555ad402-d19d-41c0-8bd5-f440de57d16b'
const AGENT_ID = '9fbd989a-06f0-4dd0-a884-7a6671536276'
const HOME_KEY = `folder:${FOLDER_ID}`
const OWNER_VIEW_KEY = personWorkspaceKey({
  folderWorkspaceId: FOLDER_ID,
  botId: AGENT_ID,
  accountId: OWNER_VIEW_ACCOUNT
})
const OWNER_VIEW_ENV = teammateViewOwner(OWNER_VIEW_KEY)
const OWNER_VIEW_HOST = teammateViewHostId(OWNER_VIEW_KEY)

const LOCAL_REPO: Repo = {
  id: '924ca4dc-b59b-4688-874a-84077e405ec3',
  path: 'C:\\Users\\teammate\\git\\orca',
  displayName: 'orca',
  badgeColor: '#3b82f6',
  addedAt: 1,
  executionHostId: LOCAL_EXECUTION_HOST_ID
}
const LOCAL_WORKTREE: Worktree = {
  id: `${LOCAL_REPO.id}::C:\\Users\\teammate\\git\\orca`,
  repoId: LOCAL_REPO.id,
  path: 'C:\\Users\\teammate\\git\\orca',
  head: 'abc1234',
  branch: 'main',
  isBare: false,
  isMainWorktree: true,
  displayName: 'orca',
  comment: '',
  linkedIssue: null,
  linkedLinearIssue: null,
  linkedPR: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 1,
  hostId: LOCAL_EXECUTION_HOST_ID
}

const OWNER_GHOST_REPO: Repo = {
  id: '32a0226d-9f33-42e8-8b7b-24867dea06d4',
  path: '/Users/owner/git/orca',
  displayName: 'orca',
  badgeColor: '#10b981',
  addedAt: 1
}
const OWNER_GHOST_WORKTREE: Worktree = {
  id: `${OWNER_GHOST_REPO.id}::/Users/owner/orca/workspaces/orca/pencilfish-1572`,
  repoId: OWNER_GHOST_REPO.id,
  path: '/Users/owner/orca/workspaces/orca/pencilfish-1572',
  head: 'def5678',
  branch: 'pencilfish-1572',
  isBare: false,
  isMainWorktree: false,
  displayName: 'pencilfish-1572',
  comment: '',
  linkedIssue: null,
  linkedLinearIssue: null,
  linkedPR: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 2
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: view entry reads only these fields.
const SHARED_AGENT = {
  id: AGENT_ID,
  hostId: SHARE_HOST_ID,
  folderWorkspaceId: FOLDER_ID,
  shareViewer: { accountId: 'acct-teammate', ownerName: 'Owner', teammates: [] }
} as unknown as Bot

const HOST_STATUS: RuntimeStatus = {
  runtimeId: 'owner-runtime-1',
  rendererGraphEpoch: 1,
  graphStatus: 'ready',
  authoritativeWindowId: null,
  liveTabCount: 1,
  liveLeafCount: 1,
  protocolVersion: RUNTIME_PROTOCOL_VERSION,
  deviceScope: 'runtime',
  capabilities: [BOTS_SHARE_TEAMMATE_VIEWS_CAPABILITY, BOTS_SHARE_OWNER_VIEW_CAPABILITY]
}

const SHARE_HOST_SNAPSHOT: RuntimeHostStatusSnapshot = {
  environmentId: SHARE_ENV_ID,
  pairingRevision: 0,
  sequence: 1,
  sharedHost: true,
  transport: 'ready',
  verification: 'verified',
  status: HOST_STATUS,
  checkedAt: 100
}

const ROGUE_VIEW_EVIDENCE_SNAPSHOT: RuntimeHostStatusSnapshot = {
  environmentId: OWNER_VIEW_ENV,
  pairingRevision: 0,
  sequence: 1,
  sharedHost: true,
  transport: 'connecting',
  verification: 'checking',
  status: null,
  checkedAt: 100
}

const ROGUE_VIEW_SNAPSHOT: RuntimeHostStatusSnapshot = {
  ...SHARE_HOST_SNAPSHOT,
  environmentId: OWNER_VIEW_ENV,
  sequence: 2,
  checkedAt: 101
}

describe('shared-host teammate view isolation in renderer', () => {
  const unsubs: (() => void)[] = []

  beforeEach(() => {
    resetWebSessionTabsSyncTestState()
    clearRuntimeCompatibilityCache()
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  afterEach(() => {
    vi.useRealTimers()
    for (const stop of unsubs.splice(0).toReversed()) {
      stop()
    }
    resetWebSessionTabsSyncTestState()
    clearRuntimeCompatibilityCache()
    vi.unstubAllGlobals()
  })

  it('renders the owner workspace without leaking host status, subscriptions, catalog rows, or reload snapshots', async () => {
    const rpcCalls: { selector: string; method: string }[] = []
    const subscriptions = new Map<string, { selector: string; method: string }>()
    const activeSubscriptions: { id: string; selector: string; method: string }[] = []
    let nextSub = 0

    let emitOwnerViewFrame: ((response: Record<string, unknown>) => void) | null = null
    const ownerLeafId = '11111111-1111-4111-8111-111111111111'
    const buildOwnerViewFrame = (
      snapshotVersion: number,
      agentState: 'working' | 'done',
      updatedAt: number
    ): Record<string, unknown> => ({
      id: 'session.tabs.subscribe',
      ok: true,
      streaming: true,
      _meta: { runtimeId: HOST_STATUS.runtimeId },
      result: {
        type: 'snapshot',
        worktree: OWNER_VIEW_KEY,
        publicationEpoch: 'renderer:owner-1',
        snapshotVersion,
        activeGroupId: 'owner-group-1',
        activeTabId: `owner-tab-1::${ownerLeafId}`,
        activeTabType: 'terminal',
        tabGroups: [
          {
            id: 'owner-group-1',
            activeTabId: 'owner-tab-1',
            tabOrder: ['owner-tab-1']
          }
        ],
        tabs: [
          {
            type: 'terminal',
            id: `owner-tab-1::${ownerLeafId}`,
            parentTabId: 'owner-tab-1',
            leafId: ownerLeafId,
            title: 'Owner Shell',
            customTitle: null,
            ptyId: 'term_owner-1',
            parentLayout: {
              root: { type: 'leaf', leafId: ownerLeafId },
              activeLeafId: ownerLeafId,
              expandedLeafId: null,
              ptyIdsByLeafId: { [ownerLeafId]: 'term_owner-1' }
            },
            isActive: true,
            status: 'ready',
            terminal: 'term_owner-1',
            agentStatus: {
              state: agentState,
              prompt: 'fix build',
              agentType: 'claude',
              paneKey: `owner-tab-1:${ownerLeafId}`,
              worktreeId: OWNER_VIEW_KEY,
              terminalHandle: 'term_owner-1',
              updatedAt,
              stateStartedAt: updatedAt,
              stateHistory: []
            }
          }
        ]
      }
    })

    vi.stubGlobal('api', {
      ...window.api,
      sharedBotHosts: {
        list: vi.fn(async () => ({
          sharing: true,
          hosts: [
            {
              shareId: 'share-1',
              environmentId: SHARE_ENV_ID,
              botId: AGENT_ID,
              botName: 'Workspace Helper',
              ownerName: 'Owner',
              link: 'live',
              accepting: false,
              holds: false,
              held: []
            }
          ],
          requests: []
        })),
        onChanged: vi.fn(() => () => {})
      },
      runtimeEnvironments: {
        ...window.api?.runtimeEnvironments,
        list: vi.fn(async () => []),
        getStatusSnapshots: vi.fn(async () => [SHARE_HOST_SNAPSHOT, ROGUE_VIEW_SNAPSHOT]),
        onCatalogChanged: vi.fn(() => () => {}),
        bindTeammateView: vi.fn(async () => {}),
        call: vi.fn(async (args: { selector: string; method: string }) => {
          rpcCalls.push({ selector: args.selector, method: args.method })
          if (args.method === 'status.get') {
            return { ok: true, result: HOST_STATUS, _meta: { runtimeId: HOST_STATUS.runtimeId } }
          }
          if (args.method === 'repo.list') {
            return {
              ok: true,
              result: { repos: [OWNER_GHOST_REPO], projects: [], projectHostSetups: [] },
              _meta: { runtimeId: HOST_STATUS.runtimeId }
            }
          }
          if (args.method === 'worktree.list' || args.method === 'worktree.detectedList') {
            return {
              ok: true,
              result: { worktrees: [OWNER_GHOST_WORKTREE] },
              _meta: { runtimeId: HOST_STATUS.runtimeId }
            }
          }
          if (args.method === 'folderWorkspace.list') {
            return {
              ok: true,
              result: {
                folderWorkspaces: [
                  makeFolderWorkspace({
                    id: FOLDER_ID,
                    name: 'Home',
                    executionHostId: SHARE_HOST_ID
                  })
                ]
              },
              _meta: { runtimeId: HOST_STATUS.runtimeId }
            }
          }
          if (args.method === 'projectGroup.list') {
            return {
              ok: true,
              result: { groups: [] },
              _meta: { runtimeId: HOST_STATUS.runtimeId }
            }
          }
          if (args.method === 'session.tabs.listAll') {
            return {
              ok: true,
              result: { snapshots: [] },
              _meta: { runtimeId: HOST_STATUS.runtimeId }
            }
          }
          if (args.method === 'ui.get') {
            return {
              ok: true,
              result: { ui: { workspaceStatuses: [] } },
              _meta: { runtimeId: HOST_STATUS.runtimeId }
            }
          }
          if (args.method === 'agentActivity.marks') {
            return {
              ok: true,
              result: { epoch: 'owner-epoch-1', revision: 1, reset: true, marks: {} },
              _meta: { runtimeId: HOST_STATUS.runtimeId }
            }
          }
          return { ok: true, result: {}, _meta: { runtimeId: HOST_STATUS.runtimeId } }
        }),
        subscribe: vi.fn(
          async (
            args: { selector: string; method: string },
            callbacks?: { onResponse?: (response: Record<string, unknown>) => void }
          ) => {
            const id = `sub-${++nextSub}`
            subscriptions.set(id, { selector: args.selector, method: args.method })
            activeSubscriptions.push({ id, selector: args.selector, method: args.method })
            if (args.method === 'session.tabs.subscribe' && args.selector === OWNER_VIEW_ENV) {
              emitOwnerViewFrame = callbacks?.onResponse ?? null
              queueMicrotask(() => {
                emitOwnerViewFrame?.(buildOwnerViewFrame(1, 'working', Date.now()))
              })
            }
            return {
              unsubscribe: vi.fn(() => {
                subscriptions.delete(id)
              }),
              sendBinary: vi.fn()
            }
          }
        )
      },
      ui: {
        ...window.api?.ui,
        set: vi.fn(async () => {})
      }
    })

    // Seed the teammate's own local repo/worktree and shared agent Home.
    useAppStore.setState({
      repos: [LOCAL_REPO],
      worktreesByRepo: { [LOCAL_REPO.id]: [LOCAL_WORKTREE] },
      folderWorkspaces: [
        makeFolderWorkspace({
          id: FOLDER_ID,
          name: 'Workspace Home',
          executionHostId: SHARE_HOST_ID
        })
      ],
      workspaceSessionReady: true
    })
    useAppStore.getState().setActiveWorktree(HOME_KEY, SHARE_HOST_ID)

    const stopCatalog = installSharedBotHostCatalog()
    unsubs.push(stopCatalog)
    const bridgeUnsubs: (() => void)[] = []
    const stopBridge = registerRuntimeClientIpcBridge(bridgeUnsubs, {
      worktreeChangeRefreshQueue: { enqueue: vi.fn(), dispose: vi.fn() },
      activateNotifiedWorktree: vi.fn(async () => null)
    })
    unsubs.push(() => {
      stopBridge()
      for (const fn of bridgeUnsubs) {
        fn()
      }
    })

    // Wait for shared host list and capability probe to settle.
    await ensureRuntimeEnvironmentCompatible(SHARE_ENV_ID)
    useAppStore.getState().applyRuntimeHostStatusSnapshot(SHARE_HOST_SNAPSHOT)

    const tabsSync = renderHook(() => useWebSessionTabsSync())
    unsubs.push(() => tabsSync.unmount())

    // Switch to the owner's view.
    act(() => {
      viewTeammateWorkspace(SHARED_AGENT, OWNER_VIEW_ACCOUNT, 'people-row')
    })

    // (c) Teammate view renders the owner's workspace tabs and live status (host status,
    // "N working" count, tab spinner) and updates live as the stream changes.
    await vi.waitFor(() => {
      const state = useAppStore.getState()
      expect(state.activeWorktreeId).toBe(OWNER_VIEW_KEY)
      expect(state.activeWorkspaceExecutionHostId).toBe(OWNER_VIEW_HOST)
      expect(state.tabsByWorktree[OWNER_VIEW_KEY]?.map((tab) => tab.title)).toEqual(['Owner Shell'])
    })
    const liveWhileWorking = useAppStore.getState()
    const viewedTab = liveWhileWorking.tabsByWorktree[OWNER_VIEW_KEY]![0]!
    expect(runtimeHostStatusEntry(readRuntimeStatuses(), OWNER_VIEW_ENV)?.status?.runtimeId).toBe(
      HOST_STATUS.runtimeId
    )
    expect(
      resolveTerminalTabActivityStatus({
        tab: viewedTab,
        agentStatusByPaneKey: liveWhileWorking.agentStatusByPaneKey,
        agentStatusEpoch: liveWhileWorking.agentStatusEpoch
      })
    ).toBe('working')
    expect(selectWorktreeActivityStatus(liveWhileWorking, OWNER_VIEW_KEY)).toBe('working')
    const workingCountBefore = selectLiveAgentStatusEntriesForWorktree(
      liveWhileWorking,
      OWNER_VIEW_KEY
    ).filter((entry) => entry.state === 'working').length
    expect(workingCountBefore).toBe(1)
    expect(formatStateCount('working', workingCountBefore)).toBe('1 working')

    // Live frame update from the viewed workspace transitions spinner and working count.
    act(() => {
      emitOwnerViewFrame?.(buildOwnerViewFrame(2, 'done', Date.now() + 1_000))
    })
    await vi.waitFor(() => {
      const updated = useAppStore.getState()
      const updatedTab = updated.tabsByWorktree[OWNER_VIEW_KEY]![0]!
      expect(
        resolveTerminalTabActivityStatus({
          tab: updatedTab,
          agentStatusByPaneKey: updated.agentStatusByPaneKey,
          agentStatusEpoch: updated.agentStatusEpoch
        })
      ).toBe('done')
      expect(
        selectLiveAgentStatusEntriesForWorktree(updated, OWNER_VIEW_KEY).filter(
          (entry) => entry.state === 'working'
        )
      ).toHaveLength(0)
      expect(selectWorktreeActivityStatus(updated, OWNER_VIEW_KEY)).toBe('done')
    })

    const expectOwnProjectsAndHostRegistryOnly = (): void => {
      const state = useAppStore.getState()
      const visibleRepos = state.repos.filter((repo) => !isRepoHiddenFromProjects(repo))
      expect(visibleRepos.map((repo) => repo.id)).toEqual([LOCAL_REPO.id])
      expect(state.repos.some((repo) => repo.executionHostId === OWNER_VIEW_HOST)).toBe(false)
      expect(
        Object.values(state.worktreesByRepo)
          .flat()
          .some((wt) => wt.hostId === OWNER_VIEW_HOST)
      ).toBe(false)
      const hidden = indexHiddenProjects(state.repos, LOCAL_EXECUTION_HOST_ID)
      expect(hidden.isProjectHidden(LOCAL_REPO.id)).toBe(false)
      const hostRegistry = buildExecutionHostRegistry({
        repos: state.repos,
        runtimeEnvironments: state.runtimeEnvironments,
        runtimeStatusByEnvironmentId: readRuntimeStatuses(),
        settings: state.settings
      })
      expect(
        hostRegistry.some(
          (host) => host.id === OWNER_VIEW_HOST || host.label.includes('teammate-view:')
        )
      ).toBe(false)
      expect(state.activityMarkSeeds.some((seed) => seed.includes('teammate-view:'))).toBe(false)
    }

    // While the view is open, push the exact sharedHost: true view snapshots main would broadcast
    // on base (evidence first, then verified status) and let the bridge and 250ms debounce settle.
    vi.useFakeTimers()
    try {
      await act(async () => {
        useAppStore.getState().applyRuntimeHostStatusSnapshot(ROGUE_VIEW_EVIDENCE_SNAPSHOT)
      })
      expect(readRuntimeStatuses().has(OWNER_VIEW_ENV)).toBe(false)

      await act(async () => {
        useAppStore.getState().applyRuntimeHostStatusSnapshot(ROGUE_VIEW_SNAPSHOT)
        await vi.advanceTimersByTimeAsync(350)
      })
    } finally {
      vi.useRealTimers()
    }

    // (a, b) While the view is open: no status entry, no clientEvents subscription, no catalog/activity
    // refresh, and Projects/repos/worktreesByRepo/host registry/activityMarkSeeds stay own-only.
    expect(readRuntimeStatuses().has(OWNER_VIEW_ENV)).toBe(false)
    expect(
      activeSubscriptions.some(
        (sub) => sub.selector === OWNER_VIEW_ENV && sub.method === 'runtime.clientEvents.subscribe'
      )
    ).toBe(false)
    expect(
      rpcCalls.filter(
        (call) =>
          call.selector === OWNER_VIEW_ENV &&
          [
            'repo.list',
            'worktree.list',
            'worktree.detectedList',
            'folderWorkspace.list',
            'projectGroup.list',
            'agentActivity.marks'
          ].includes(call.method)
      )
    ).toEqual([])
    expectOwnProjectsAndHostRegistryOnly()

    // Switch back to the teammate's own workspace.
    act(() => {
      endTeammateView(HOME_KEY, 'back')
    })

    // (b) No clientEvents (or global subscribeAll) subscription exists for the teammate-view id.
    expect(
      [...subscriptions.values()].some(
        (sub) =>
          sub.selector === OWNER_VIEW_ENV &&
          (sub.method === 'runtime.clientEvents.subscribe' ||
            sub.method === 'session.tabs.subscribeAll')
      )
    ).toBe(false)

    // (a) After switching back, teammate's Projects list and host registry remain own-only.
    const stateAfterBack = useAppStore.getState()
    expect(stateAfterBack.activeWorktreeId).toBe(HOME_KEY)
    expect(stateAfterBack.activeWorkspaceExecutionHostId).toBe(SHARE_HOST_ID)
    expectOwnProjectsAndHostRegistryOnly()

    // (d) Reload / snapshot replay admits no teammate-view snapshot and triggers no catalog sync.
    vi.useFakeTimers()
    try {
      await act(async () => {
        await useAppStore.getState().readRuntimeHostStatusSnapshots()
        await vi.advanceTimersByTimeAsync(350)
      })
    } finally {
      vi.useRealTimers()
    }
    expect(readRuntimeStatuses().has(OWNER_VIEW_ENV)).toBe(false)
    const syncState = pickRuntimeEnvironmentSyncState(useAppStore.getState(), readRuntimeStatuses())
    expect(getRuntimeClientEventEnvironmentIds(syncState)).not.toContain(OWNER_VIEW_ENV)
    expect(getReachableRuntimeEnvironmentIds(syncState)).not.toContain(OWNER_VIEW_ENV)
    expect(
      useAppStore.getState().repos.some((repo) => repo.executionHostId === OWNER_VIEW_HOST)
    ).toBe(false)

    // Renderer-side session routing never persists a teammate-view executionHostId or remote:teammate-view tab.
    const leakedPtyId = toRemoteRuntimePtyId(
      'term_8d59942e-8c2f-4092-8568-0cd59c7caac8',
      OWNER_VIEW_ENV
    )
    const routed = withTeammateViewGlobalsRouted(
      {
        activeRepoId: OWNER_GHOST_REPO.id,
        activeWorktreeId: OWNER_GHOST_WORKTREE.id,
        activeWorkspaceExecutionHostId: OWNER_VIEW_HOST,
        activeTabId: 'web-terminal-leaked',
        tabsByWorktree: {
          [LOCAL_WORKTREE.id]: [
            {
              id: 'local-tab',
              ptyId: 'pty-local-1',
              worktreeId: LOCAL_WORKTREE.id,
              title: 'Local',
              customTitle: null,
              color: null,
              sortOrder: 0,
              createdAt: 1
            }
          ],
          [OWNER_GHOST_WORKTREE.id]: [
            {
              id: 'web-terminal-leaked',
              ptyId: leakedPtyId,
              worktreeId: OWNER_GHOST_WORKTREE.id,
              title: 'Ghost',
              customTitle: null,
              color: null,
              sortOrder: 0,
              createdAt: 2
            }
          ]
        }
      },
      { activeWorktreeId: LOCAL_WORKTREE.id },
      new Map()
    )
    expect(routed.activeWorkspaceExecutionHostId).toBeNull()
    expect(routed.activeTabId).toBeNull()
    expect(routed.tabsByWorktree?.[OWNER_GHOST_WORKTREE.id]).toBeUndefined()
    expect(routed.tabsByWorktree?.[LOCAL_WORKTREE.id]?.map((tab) => tab.id)).toEqual(['local-tab'])
  })
})
