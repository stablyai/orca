import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  folderWorkspaceKey,
  type WorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { fetchWorkspaceSessionWithRuntimeHostOwners } from '../../lib/workspace/persistence/workspace-session-host-hydration'
import { splitWorkspaceSessionForWrite } from '../../lib/workspace/persistence/workspace-session-host-persistence'
import { collectFolderWorkspaceKeysFromSession } from '../../lib/workspace/persistence/workspace-session-hydration-keys'
import { useAppStore } from '../../store/index'
import { listRuntimeSessionHostsForStartup } from './startup-runtime-session-hosts'

const SHARED_ENV_ID = '635ff26d-bc9a-4f16-910a-11a0a128004a'
const SHARED_HOST_ID = toRuntimeExecutionHostId(SHARED_ENV_ID)
const SHARED_WORKSPACE = folderWorkspaceKey('4b620be2-2f45-4055-878a-f06556f2dc4a')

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

  it("recovers a text typed in a server's floating note, and saves the floating workspace here", async () => {
    const floating = 'global-floating-terminal'
    const read = await fetchWorkspaceSessionWithRuntimeHostOwners(
      {
        get: async (hostId) =>
          hostId === SHARED_HOST_ID
            ? {
                ...EMPTY_LOCAL_SESSION,
                openFilesByWorktree: {
                  [floating]: [
                    {
                      filePath: '/srv/floating/note.md',
                      relativePath: 'note.md',
                      worktreeId: floating,
                      language: 'markdown',
                      runtimeEnvironmentId: SHARED_ENV_ID,
                      dirtyDraftContent: 'typed here',
                      fromProjectMove: true,
                      workspaceMissing: true
                    }
                  ]
                }
              }
            : EMPTY_LOCAL_SESSION
      },
      [],
      [SHARED_HOST_ID]
    )
    useAppStore.getState().hydrateEditorSession(read.session)

    const { strandedEditorDrafts } = useAppStore.getState()
    expect(strandedEditorDrafts[floating]?.[0]?.dirtyDraftContent).toBe('typed here')
    // The server's partition is frozen: floating tabs opened here would be lost there.
    expect(read.contestedPrimaryHostBySessionKey[floating]).toBe('local')
    expect(read.runtimeHostIdByWorkspaceSessionKey[floating]).toBeUndefined()
  })

  it('keeps foreign floating tabs out of the merged session and local write slice when only a legacy runtime names the key', async () => {
    const floating = 'global-floating-terminal'
    const remoteWorkspace = 'repo-r::/srv/ws-1'
    const legacyRuntimeSession: WorkspaceSessionState = {
      ...EMPTY_LOCAL_SESSION,
      tabsByWorktree: {
        [floating]: [
          {
            id: 'server-float-tab',
            ptyId: null,
            worktreeId: floating,
            title: 'Server Float',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ],
        [remoteWorkspace]: [
          {
            id: 'remote-ws-tab',
            ptyId: null,
            worktreeId: remoteWorkspace,
            title: 'Remote WS',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 3
          }
        ]
      },
      unifiedTabs: {
        [floating]: [
          {
            id: 'server-float-tab',
            entityId: 'server-float-tab',
            groupId: 'server-float-group',
            worktreeId: floating,
            contentType: 'terminal',
            label: 'Server Float',
            customLabel: null,
            color: null,
            sortOrder: 0,
            isPinned: false,
            isPreview: false,
            createdAt: 1
          }
        ]
      },
      tabGroups: {
        [floating]: [
          {
            id: 'server-float-group',
            worktreeId: floating,
            activeTabId: 'server-float-tab',
            tabOrder: ['server-float-tab'],
            recentTabIds: ['server-float-tab']
          }
        ]
      },
      activeTabIdByWorktree: { [floating]: 'server-float-tab' },
      openFilesByWorktree: {
        [floating]: [
          {
            filePath: '/srv/floating/clean.md',
            relativePath: 'clean.md',
            worktreeId: floating,
            language: 'markdown'
          }
        ]
      }
    }
    const read = await fetchWorkspaceSessionWithRuntimeHostOwners(
      {
        get: async (hostId) =>
          hostId === SHARED_HOST_ID ? legacyRuntimeSession : EMPTY_LOCAL_SESSION
      },
      [],
      [SHARED_HOST_ID]
    )

    expect(read.session.tabsByWorktree?.[floating]).toBeUndefined()
    expect(read.session.unifiedTabs?.[floating]).toBeUndefined()
    expect(read.session.tabGroups?.[floating]).toBeUndefined()
    expect(read.session.activeTabIdByWorktree?.[floating]).toBeUndefined()
    expect(read.session.openFilesByWorktree?.[floating]).toBeUndefined()
    expect(read.contestedPrimaryHostBySessionKey[floating]).toBe('local')

    const slices = splitWorkspaceSessionForWrite(
      read.session,
      {
        repos: [],
        worktreesByRepo: {},
        contestedPrimaryHostBySessionKey: read.contestedPrimaryHostBySessionKey,
        contestedHostWorkspaceSessions: read.contestedHostWorkspaceSessions,
        hydratedRuntimeSessionHostIds: read.hydratedRuntimeSessionHostIds
      },
      'replace'
    )
    expect(slices.local?.tabsByWorktree?.[floating]).toBeUndefined()
    expect(slices.local?.unifiedTabs?.[floating]).toBeUndefined()
    expect(slices[SHARED_HOST_ID]?.tabsByWorktree?.[floating]?.map((tab) => tab.id)).toEqual([
      'server-float-tab'
    ])
  })

  it("keeps local floating tabs intact beside a server's floating rows while still recovering its draft", async () => {
    const floating = 'global-floating-terminal'
    const localSession: WorkspaceSessionState = {
      ...EMPTY_LOCAL_SESSION,
      tabsByWorktree: {
        [floating]: [
          {
            id: 'local-float-tab',
            ptyId: null,
            worktreeId: floating,
            title: 'Local Float',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ]
      },
      openFilesByWorktree: {
        [floating]: [
          {
            filePath: '/local/floating/note.md',
            relativePath: 'note.md',
            worktreeId: floating,
            language: 'markdown'
          }
        ]
      }
    }
    const remoteWorkspace = 'repo-r::/srv/ws-2'
    const runtimeSession: WorkspaceSessionState = {
      ...EMPTY_LOCAL_SESSION,
      tabsByWorktree: {
        [floating]: [
          {
            id: 'server-float-tab',
            ptyId: null,
            worktreeId: floating,
            title: 'Server Float',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 2
          }
        ],
        [remoteWorkspace]: [
          {
            id: 'remote-ws-tab-2',
            ptyId: null,
            worktreeId: remoteWorkspace,
            title: 'Remote WS 2',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 3
          }
        ]
      },
      openFilesByWorktree: {
        [floating]: [
          {
            filePath: '/srv/floating/note.md',
            relativePath: 'note.md',
            worktreeId: floating,
            language: 'markdown',
            runtimeEnvironmentId: SHARED_ENV_ID,
            dirtyDraftContent: 'server unsaved text',
            fromProjectMove: true,
            workspaceMissing: true
          }
        ]
      }
    }
    const read = await fetchWorkspaceSessionWithRuntimeHostOwners(
      {
        get: async (hostId) => (hostId === SHARED_HOST_ID ? runtimeSession : localSession)
      },
      [],
      [SHARED_HOST_ID]
    )

    expect(read.session.tabsByWorktree?.[floating]?.map((tab) => tab.id)).toEqual([
      'local-float-tab'
    ])
    expect(
      read.session.openFilesByWorktree?.[floating]?.map((file) => file.filePath).sort()
    ).toEqual(['/local/floating/note.md', '/srv/floating/note.md'])

    useAppStore.getState().hydrateEditorSession(read.session)
    expect(useAppStore.getState().strandedEditorDrafts[floating]?.[0]?.dirtyDraftContent).toBe(
      'server unsaved text'
    )

    const slices = splitWorkspaceSessionForWrite(
      read.session,
      {
        repos: [],
        worktreesByRepo: {},
        contestedPrimaryHostBySessionKey: read.contestedPrimaryHostBySessionKey,
        contestedHostWorkspaceSessions: read.contestedHostWorkspaceSessions,
        hydratedRuntimeSessionHostIds: read.hydratedRuntimeSessionHostIds
      },
      'replace'
    )
    expect(slices.local?.tabsByWorktree?.[floating]?.map((tab) => tab.id)).toEqual([
      'local-float-tab'
    ])
    expect(slices[SHARED_HOST_ID]?.tabsByWorktree?.[floating]?.map((tab) => tab.id)).toEqual([
      'server-float-tab'
    ])
  })

  it("reads the saved tabs of a paired machine's own WSL host, which no saved server names", async () => {
    const relayed: ExecutionHostId = 'runtime:relayed-wsl%3Adesk%3Awsl%253AUbuntu'
    vi.stubGlobal('window', {
      api: {
        runtimeEnvironments: { list: async () => [{ id: 'desk' }] },
        session: {
          listHostIds: async () => [
            'local',
            relayed,
            'runtime:relayed-wsl%3Aremoved%3Awsl%253AUbuntu',
            'runtime:removed'
          ]
        }
      }
    })

    expect((await listRuntimeSessionHostsForStartup()).hostIds).toEqual(['runtime:desk', relayed])
  })
})
