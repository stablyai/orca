import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { PublicKnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  folderWorkspaceKey,
  type WorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { fetchWorkspaceSessionWithRuntimeHostOwners } from '../../lib/workspace/persistence/workspace-session-host-hydration'
import { collectFolderWorkspaceKeysFromSession } from '../../lib/workspace/persistence/workspace-session-hydration-keys'
import { useAppStore } from '../../store/index'
import { listRuntimeSessionHostsForStartup } from './startup-runtime-session-hosts'

const SHARED_ENV_ID = '635ff26d-bc9a-4f16-910a-11a0a128004a'
const SHARED_HOST_ID = toRuntimeExecutionHostId(SHARED_ENV_ID)
const SHARED_WORKSPACE = folderWorkspaceKey('4b620be2-2f45-4055-878a-f06556f2dc4a')

const PAIRED_ENV_ID = 'paired-server-env-1'
const PAIRED_HOST_ID = toRuntimeExecutionHostId(PAIRED_ENV_ID)
const PAIRED_WORKSPACE = folderWorkspaceKey('paired-workspace-1')

const LOCAL_WORKSPACE = folderWorkspaceKey('owner-local-workspace-1')

const EMPTY_LOCAL_SESSION: WorkspaceSessionState = {
  activeRepoId: null,
  activeWorktreeId: null,
  activeTabId: null,
  tabsByWorktree: {},
  terminalLayoutsByTabId: {}
}

function makeSplitPartition(args: {
  workspaceKey: WorkspaceKey
  hostId: ExecutionHostId
  leftGroupId: string
  rightGroupId: string
  chatTabId: string
  chatSessionId: string
  terminalTabId: string
}): WorkspaceSessionState {
  const {
    workspaceKey,
    hostId,
    leftGroupId,
    rightGroupId,
    chatTabId,
    chatSessionId,
    terminalTabId
  } = args
  return {
    activeRepoId: null,
    activeWorktreeId: workspaceKey,
    activeWorkspaceKey: workspaceKey,
    activeWorkspaceExecutionHostId: hostId,
    activeTabId: terminalTabId,
    tabsByWorktree: {
      [workspaceKey]: [
        {
          id: terminalTabId,
          ptyId: `${hostId}@@term-1`,
          worktreeId: workspaceKey,
          title: 'Terminal',
          defaultTitle: 'Terminal',
          customTitle: null,
          color: null,
          isPinned: false,
          sortOrder: 0,
          createdAt: 100
        }
      ]
    },
    terminalLayoutsByTabId: {
      [terminalTabId]: {
        root: { type: 'leaf', leafId: 'leaf-1' },
        activeLeafId: 'leaf-1',
        expandedLeafId: null
      }
    },
    unifiedTabs: {
      [workspaceKey]: [
        {
          id: chatTabId,
          entityId: chatSessionId,
          groupId: leftGroupId,
          worktreeId: workspaceKey,
          executionHostId: hostId,
          contentType: 'agent-session',
          agentSessionAgent: 'claude',
          label: 'Home',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 99,
          isPinned: true
        },
        {
          id: terminalTabId,
          entityId: terminalTabId,
          groupId: rightGroupId,
          worktreeId: workspaceKey,
          executionHostId: hostId,
          contentType: 'terminal',
          label: 'Terminal',
          customLabel: null,
          color: null,
          sortOrder: 0,
          createdAt: 100,
          isPreview: false,
          isPinned: false
        }
      ]
    },
    tabGroups: {
      [workspaceKey]: [
        {
          id: leftGroupId,
          worktreeId: workspaceKey,
          activeTabId: chatTabId,
          tabOrder: [chatTabId],
          recentTabIds: [chatTabId]
        },
        {
          id: rightGroupId,
          worktreeId: workspaceKey,
          activeTabId: terminalTabId,
          tabOrder: [terminalTabId],
          recentTabIds: [terminalTabId]
        }
      ]
    },
    tabGroupLayouts: {
      [workspaceKey]: {
        type: 'split',
        direction: 'horizontal',
        first: { type: 'leaf', groupId: leftGroupId },
        second: { type: 'leaf', groupId: rightGroupId },
        ratio: 0.5
      }
    },
    activeGroupIdByWorktree: {
      [workspaceKey]: rightGroupId
    },
    activeTabIdByWorktree: {
      [workspaceKey]: terminalTabId
    },
    activeWorktreeIdsOnShutdown: [workspaceKey],
    terminalTopologyRevisionByRepoId: {}
  }
}

function resetTabStore(): void {
  useAppStore.setState({
    groupsByWorktree: {},
    layoutByWorktree: {},
    unifiedTabsByWorktree: {},
    activeGroupIdByWorktree: {},
    hydratedRuntimeSessionHostIds: []
  })
}

function pairedEnvironment(id: string, sshTargetId?: string): PublicKnownRuntimeEnvironment {
  return {
    id,
    name: 'Paired Server',
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: 'rt-1',
    endpoints: [],
    preferredEndpointId: 'ep-1',
    ...(sshTargetId
      ? {
          sshAccess: {
            sshTargetId,
            sshTargetGeneration: 1,
            localPort: 2222,
            remotePort: 6779,
            endpointId: 'ep-1',
            previousPreferredEndpointId: 'ep-1'
          }
        }
      : {})
  }
}

describe('listRuntimeSessionHostsForStartup', () => {
  beforeEach(() => {
    resetTabStore()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    resetTabStore()
  })

  it('restores a teammate saved split when paired environments are empty and the host is only in shared hosts', async () => {
    // Matches the teammate startup input shape: empty paired-environment store, local repos only,
    // and the shared workspace host listed only through the shared-hosts registry.
    vi.stubGlobal('window', {
      api: {
        runtimeEnvironments: {
          list: async () => []
        },
        sharedBotHosts: {
          list: async () => ({
            hosts: [
              {
                environmentId: SHARED_ENV_ID,
                shareId: 'share-1',
                botId: 'agent-1',
                botName: 'Workspace Agent',
                ownerName: 'Owner',
                link: 'offline' as const,
                holds: false,
                held: []
              }
            ],
            sharing: true
          })
        }
      }
    })

    const sharedPartition = makeSplitPartition({
      workspaceKey: SHARED_WORKSPACE,
      hostId: SHARED_HOST_ID,
      leftGroupId: 'group-left',
      rightGroupId: 'group-right',
      chatTabId: 'structured-agent-session-8f2b018e-a050-40b2-bee1-2cbd2a75a6cc',
      chatSessionId: '8f2b018e-a050-40b2-bee1-2cbd2a75a6cc',
      terminalTabId: 'web-terminal-81384d9c-255e-4cb5-ae4d-038ff255fd0d'
    })
    const localRepos = [
      { id: 'local-repo-1', connectionId: null, executionHostId: undefined },
      { id: 'local-repo-2', connectionId: null, executionHostId: undefined }
    ]
    const partitionsRead: string[] = []
    const sessionApi = {
      get: async (hostId?: ExecutionHostId) => {
        partitionsRead.push(hostId ?? 'local')
        return hostId === SHARED_HOST_ID ? sharedPartition : EMPTY_LOCAL_SESSION
      }
    }

    const startupHosts = await listRuntimeSessionHostsForStartup()
    const sessionRead = await fetchWorkspaceSessionWithRuntimeHostOwners(
      sessionApi,
      localRepos,
      startupHosts.hostIds,
      startupHosts.sshHostIdByRuntimeHostId
    )
    const options = {
      additionalValidWorkspaceKeys: collectFolderWorkspaceKeysFromSession(sessionRead.session)
    }
    useAppStore.getState().hydrateWorkspaceSession(sessionRead.session, {
      ...sessionRead,
      ...options
    })
    useAppStore.getState().hydrateTabsSession(sessionRead.session, options)

    const state = useAppStore.getState()
    expect(partitionsRead).toEqual(['local', SHARED_HOST_ID])
    expect(sessionRead.hydratedRuntimeSessionHostIds).toEqual([SHARED_HOST_ID])
    expect(sessionRead.runtimeHostIdByWorkspaceSessionKey[SHARED_WORKSPACE]).toBe(SHARED_HOST_ID)
    expect(
      state.groupsByWorktree[SHARED_WORKSPACE]?.map((group) => ({
        id: group.id,
        tabOrder: group.tabOrder
      }))
    ).toEqual([
      {
        id: 'group-left',
        tabOrder: ['structured-agent-session-8f2b018e-a050-40b2-bee1-2cbd2a75a6cc']
      },
      {
        id: 'group-right',
        tabOrder: ['web-terminal-81384d9c-255e-4cb5-ae4d-038ff255fd0d']
      }
    ])
    expect(state.layoutByWorktree[SHARED_WORKSPACE]).toEqual({
      type: 'split',
      direction: 'horizontal',
      first: { type: 'leaf', groupId: 'group-left' },
      second: { type: 'leaf', groupId: 'group-right' },
      ratio: 0.5
    })
  })

  it('omits shared hosts at startup when team sharing is off or unknown', async () => {
    for (const sharing of [false, null] as const) {
      vi.stubGlobal('window', {
        api: {
          runtimeEnvironments: { list: async () => [] },
          sharedBotHosts: {
            list: async () => ({
              hosts: [
                {
                  environmentId: SHARED_ENV_ID,
                  shareId: 'share-1',
                  botId: 'agent-1',
                  botName: 'Workspace Agent',
                  ownerName: 'Owner',
                  link: 'offline' as const,
                  holds: false,
                  held: []
                }
              ],
              sharing
            })
          }
        }
      })
      const startupHosts = await listRuntimeSessionHostsForStartup()
      expect(startupHosts.hostIds).toEqual([])
    }
  })

  it('keeps owner local and paired-server startup restore byte-identical with and without shared hosts', async () => {
    const localPartition = makeSplitPartition({
      workspaceKey: LOCAL_WORKSPACE,
      hostId: 'local',
      leftGroupId: 'owner-left',
      rightGroupId: 'owner-right',
      chatTabId: 'structured-agent-session-owner-chat',
      chatSessionId: 'owner-chat',
      terminalTabId: 'owner-term-1'
    })
    const pairedPartition = makeSplitPartition({
      workspaceKey: PAIRED_WORKSPACE,
      hostId: PAIRED_HOST_ID,
      leftGroupId: 'paired-left',
      rightGroupId: 'paired-right',
      chatTabId: 'structured-agent-session-paired-chat',
      chatSessionId: 'paired-chat',
      terminalTabId: 'paired-term-1'
    })
    const sharedPartition = makeSplitPartition({
      workspaceKey: SHARED_WORKSPACE,
      hostId: SHARED_HOST_ID,
      leftGroupId: 'shared-left',
      rightGroupId: 'shared-right',
      chatTabId: 'structured-agent-session-shared-chat',
      chatSessionId: 'shared-chat',
      terminalTabId: 'shared-term-1'
    })

    const sessionApi = {
      get: async (hostId?: ExecutionHostId) => {
        if (hostId === PAIRED_HOST_ID) {
          return pairedPartition
        }
        if (hostId === SHARED_HOST_ID) {
          return sharedPartition
        }
        return localPartition
      }
    }

    const runStartupRestore = async (includeSharedHost: boolean) => {
      resetTabStore()
      vi.stubGlobal('window', {
        api: {
          runtimeEnvironments: {
            list: async () => [pairedEnvironment(PAIRED_ENV_ID, 'ssh-target-1')]
          },
          sharedBotHosts: {
            list: async () => ({
              hosts: includeSharedHost
                ? [
                    {
                      environmentId: SHARED_ENV_ID,
                      shareId: 'share-1',
                      botId: 'agent-1',
                      botName: 'Workspace Agent',
                      ownerName: 'Owner',
                      link: 'live' as const,
                      holds: false,
                      held: []
                    }
                  ]
                : [],
              sharing: true
            })
          }
        }
      })

      const startupHosts = await listRuntimeSessionHostsForStartup()
      const sessionRead = await fetchWorkspaceSessionWithRuntimeHostOwners(
        sessionApi,
        [],
        startupHosts.hostIds,
        startupHosts.sshHostIdByRuntimeHostId
      )
      const options = {
        additionalValidWorkspaceKeys: collectFolderWorkspaceKeysFromSession(sessionRead.session)
      }
      useAppStore.getState().hydrateWorkspaceSession(sessionRead.session, {
        ...sessionRead,
        ...options
      })
      useAppStore.getState().hydrateTabsSession(sessionRead.session, options)

      const state = useAppStore.getState()
      const snapshotWorkspace = (workspaceKey: WorkspaceKey) => ({
        groups: state.groupsByWorktree[workspaceKey],
        layout: state.layoutByWorktree[workspaceKey],
        unifiedTabs: state.unifiedTabsByWorktree[workspaceKey],
        activeGroupId: state.activeGroupIdByWorktree[workspaceKey],
        runtimeHostOwner: sessionRead.runtimeHostIdByWorkspaceSessionKey[workspaceKey] ?? null
      })

      return {
        hostIds: startupHosts.hostIds,
        sshHostMapping: [...startupHosts.sshHostIdByRuntimeHostId.entries()],
        ownerLocal: snapshotWorkspace(LOCAL_WORKSPACE),
        pairedServer: snapshotWorkspace(PAIRED_WORKSPACE),
        sharedWorkspace: snapshotWorkspace(SHARED_WORKSPACE)
      }
    }

    const baseline = await runStartupRestore(false)
    const withShared = await runStartupRestore(true)

    expect(baseline.hostIds).toEqual([PAIRED_HOST_ID])
    expect(withShared.hostIds).toEqual([PAIRED_HOST_ID, SHARED_HOST_ID])
    expect(withShared.sshHostMapping).toEqual(baseline.sshHostMapping)
    expect(withShared.sshHostMapping).toEqual([[PAIRED_HOST_ID, 'ssh:ssh-target-1']])

    // Owner local workspace and paired-server restore are byte-identical with and without shared hosts.
    expect(JSON.stringify(withShared.ownerLocal)).toBe(JSON.stringify(baseline.ownerLocal))
    expect(JSON.stringify(withShared.pairedServer)).toBe(JSON.stringify(baseline.pairedServer))
    expect(withShared.ownerLocal.layout).toEqual({
      type: 'split',
      direction: 'horizontal',
      first: { type: 'leaf', groupId: 'owner-left' },
      second: { type: 'leaf', groupId: 'owner-right' },
      ratio: 0.5
    })
    expect(withShared.pairedServer.layout).toEqual({
      type: 'split',
      direction: 'horizontal',
      first: { type: 'leaf', groupId: 'paired-left' },
      second: { type: 'leaf', groupId: 'paired-right' },
      ratio: 0.5
    })

    // Shared workspace split is restored only when shared hosts are included.
    expect(baseline.sharedWorkspace.layout).toBeUndefined()
    expect(withShared.sharedWorkspace.layout).toEqual({
      type: 'split',
      direction: 'horizontal',
      first: { type: 'leaf', groupId: 'shared-left' },
      second: { type: 'leaf', groupId: 'shared-right' },
      ratio: 0.5
    })
  })
})
