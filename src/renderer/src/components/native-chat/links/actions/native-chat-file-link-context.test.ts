import { describe, expect, it } from 'vitest'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { chatFolderFileReference } from '../../../../../../shared/native-chat/input/composer/native-chat-mention-folder'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { composeWorktreeId } from '../../../../../../shared/worktree/id'
import { getRemoteFileArgs } from '../../../../runtime/files/runtime-file-routing'
import {
  reconcileGroupFileContexts,
  selectBotGroupTurnFileContext
} from '../../../bots/BotGroupTranscriptOwner'
import { resolveBotGroupTurnLinkContext } from '../../../bots/use-bot-group-room-links'
import { resolveNativeChatMentionWorkspace } from '../../composer/pickers/native-chat-file-mention-token'
import { resolveNativeChatImageRuntimeContext } from '../../media/images/native-chat-image-runtime-context'
import { nativeChatImageFileLinkContext } from '../../media/images/native-chat-markdown-image-owner'
import { resolveNativeChatFileLink } from './native-chat-file-link'
import {
  resolveNativeChatFileLinkContext,
  type NativeChatFileLinkState
} from './native-chat-file-link-context'

function makeBotChatState(input: {
  botWorkspaceId: string
  botHomePath: string
  botHostId?: `runtime:${string}` | 'local'
  tabId: string
  sessionId: string
  launchDirectory?: string
  repos?: {
    id: string
    path: string
    executionHostId?: `runtime:${string}` | 'local'
  }[]
  worktrees?: {
    id: string
    repoId: string
    path: string
    hostId?: ExecutionHostId
    runtimeOwnerEnvironmentId?: string
  }[]
}): NativeChatFileLinkState {
  const botWorkspaceKey = folderWorkspaceKey(input.botWorkspaceId)
  const chatTab = {
    id: input.tabId,
    entityId: input.sessionId,
    groupId: 'grp-1',
    worktreeId: botWorkspaceKey,
    contentType: 'agent-session' as const,
    agentSessionAgent: 'claude' as const,
    label: 'Chat',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
  const worktreesByRepo: NativeChatFileLinkState['worktreesByRepo'] = {}
  for (const wt of input.worktrees ?? []) {
    worktreesByRepo[wt.repoId] = [
      ...(worktreesByRepo[wt.repoId] ?? []),
      {
        id: wt.id,
        repoId: wt.repoId,
        path: wt.path,
        ...(wt.hostId ? { hostId: wt.hostId } : {}),
        ...(wt.runtimeOwnerEnvironmentId
          ? { runtimeOwnerEnvironmentId: wt.runtimeOwnerEnvironmentId }
          : {}),
        head: 'abc',
        branch: 'main',
        isBare: false,
        isMainWorktree: true,
        displayName: 'main',
        comment: '',
        linkedIssue: null,
        linkedPR: null,
        linkedLinearIssue: null,
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 1
      }
    ]
  }
  return {
    repos: (input.repos ?? []).map((repo) => ({
      id: repo.id,
      path: repo.path,
      displayName: repo.id,
      badgeColor: '#0ea5e9',
      addedAt: 1,
      ...(repo.executionHostId ? { executionHostId: repo.executionHostId } : {})
    })),
    settings: null,
    worktreesByRepo,
    detectedWorktreesByRepo: {},
    folderWorkspaces: [
      {
        id: input.botWorkspaceId,
        projectGroupId: 'pg-bots',
        name: 'Architect',
        folderPath: input.botHomePath,
        ...(input.botHostId && input.botHostId !== 'local'
          ? { executionHostId: input.botHostId }
          : {}),
        linkedTask: null,
        comment: '',
        isPinned: false,
        isArchived: false,
        isUnread: false,
        sortOrder: 0,
        lastActivityAt: 1,
        createdAt: 1,
        updatedAt: 1
      }
    ],
    projectGroups: [],
    floatingWorkspacePath: null,
    tabsByWorktree: {},
    unifiedTabsByWorktree: {
      [botWorkspaceKey]: [chatTab]
    },
    structuredSessionLaunchDirectoryByTabId: input.launchDirectory
      ? {
          [input.tabId]: {
            sessionId: input.sessionId,
            launchDirectory: input.launchDirectory
          }
        }
      : {}
  }
}

describe('native chat file links and @ mentions with external bot workingDirectory', () => {
  it('resolves POSIX and Windows relative links against external workingDirectory while preserving remote subfolder routing', () => {
    const botHomePath = '/Users/me/.orca/bots/architect'
    const repoRoot = '/Users/me/项目 Workspace/my-app'
    const packageDir = `${repoRoot}/packages/ui`
    const worktreeId = composeWorktreeId('repo-app', repoRoot)
    const state = makeBotChatState({
      botWorkspaceId: 'fw-bot',
      botHomePath,
      tabId: 'tab-bot-1',
      sessionId: 'sess-1',
      launchDirectory: packageDir,
      repos: [{ id: 'repo-app', path: repoRoot }],
      worktrees: [{ id: worktreeId, repoId: 'repo-app', path: repoRoot }]
    })

    const context = resolveNativeChatFileLinkContext(state, 'tab-bot-1')
    expect(context?.pathBase).toBe(packageDir)

    const remoteHostId = toRuntimeExecutionHostId('env-remote-1')
    const roomHome = {
      id: 'fw-room',
      projectGroupId: 'pg-bots',
      name: 'Room',
      folderPath: '/srv/.orca/bots/room',
      executionHostId: remoteHostId,
      linkedTask: null,
      comment: '',
      isPinned: false,
      isArchived: false,
      isUnread: false,
      sortOrder: 0,
      lastActivityAt: 1,
      createdAt: 1,
      updatedAt: 1
    }
    const botHome = {
      ...roomHome,
      id: 'fw-bot',
      name: 'Architect',
      folderPath: '/srv/.orca/bots/architect'
    }
    const poolKey = {}
    // Before the first status summary arrives for a session, group consumers must withhold context (`null`), then fall back to Home once confirmed.
    const pendingSummary = reconcileGroupFileContexts({
      poolKey,
      bots: [{ id: 'bot-1', folderWorkspaceId: 'fw-bot' }],
      room: { id: 'room-1', folderWorkspaceId: 'fw-room', hostId: remoteHostId },
      folders: [roomHome, botHome],
      tabId: 'tab-room-1',
      target: { kind: 'environment', environmentId: 'env-remote-1' },
      hostId: remoteHostId,
      memberSessions: [{ botId: 'bot-1', sessionId: 'sess-1' }],
      sessionDirectoryKey: JSON.stringify([['sess-1', null, null]]),
      externalWorkspacePathsKey: ''
    })
    expect(pendingSummary.get('sess-1')).toBeNull()
    expect(selectBotGroupTurnFileContext(pendingSummary, 'sess-1', 'bot-1')).toBeNull()
    expect(resolveBotGroupTurnLinkContext(pendingSummary, 'sess-1', 'bot-1')).toBeNull()

    const homeConfirmed = reconcileGroupFileContexts({
      poolKey,
      bots: [{ id: 'bot-1', folderWorkspaceId: 'fw-bot' }],
      room: { id: 'room-1', folderWorkspaceId: 'fw-room', hostId: remoteHostId },
      folders: [roomHome, botHome],
      tabId: 'tab-room-1',
      target: { kind: 'environment', environmentId: 'env-remote-1' },
      hostId: remoteHostId,
      memberSessions: [{ botId: 'bot-1', sessionId: 'sess-1' }],
      sessionDirectoryKey: JSON.stringify([['sess-1', 'folder:fw-bot', null]]),
      externalWorkspacePathsKey: ''
    })
    expect(homeConfirmed.get('sess-1')?.runtimeContext.worktreePath).toBe(botHome.folderPath)

    // Frozen/hidden historical session with no live status summary resolves via persisted sessionLocations from bots.groups.read.
    const frozenHistorical = reconcileGroupFileContexts({
      poolKey,
      bots: [{ id: 'bot-1', folderWorkspaceId: 'fw-bot' }],
      room: { id: 'room-1', folderWorkspaceId: 'fw-room', hostId: remoteHostId },
      folders: [roomHome, botHome],
      tabId: 'tab-room-1',
      target: { kind: 'environment', environmentId: 'env-remote-1' },
      hostId: remoteHostId,
      memberSessions: [
        {
          botId: 'bot-1',
          sessionId: 'sess-frozen',
          persistedWorkspaceId: `worktree:${worktreeId}`,
          persistedLaunchDirectory: packageDir
        }
      ],
      sessionDirectoryKey: '',
      externalWorkspacePathsKey: JSON.stringify([[`worktree:${worktreeId}`, repoRoot]])
    })
    expect(frozenHistorical.get('sess-frozen')?.fileLinkContext.pathBase).toBe(packageDir)

    const sessionDirectoryKey = JSON.stringify([['sess-1', `worktree:${worktreeId}`, packageDir]])
    // While the remote workspace root is not yet hydrated in the catalog, group consumers must return null rather than falling back to Bot Home.
    const unhydrated = reconcileGroupFileContexts({
      poolKey,
      bots: [{ id: 'bot-1', folderWorkspaceId: 'fw-bot' }],
      room: { id: 'room-1', folderWorkspaceId: 'fw-room', hostId: remoteHostId },
      folders: [roomHome, botHome],
      tabId: 'tab-room-1',
      target: { kind: 'environment', environmentId: 'env-remote-1' },
      hostId: remoteHostId,
      memberSessions: [{ botId: 'bot-1', sessionId: 'sess-1' }],
      sessionDirectoryKey,
      externalWorkspacePathsKey: JSON.stringify([[`worktree:${worktreeId}`, null]])
    })
    expect(unhydrated.get('bot-1')).toBeDefined()
    expect(unhydrated.get('sess-1')).toBeNull()
    expect(selectBotGroupTurnFileContext(unhydrated, 'sess-1', 'bot-1')).toBeNull()
    expect(resolveBotGroupTurnLinkContext(unhydrated, 'sess-1', 'bot-1')).toBeNull()

    const hydrated = reconcileGroupFileContexts({
      poolKey,
      bots: [{ id: 'bot-1', folderWorkspaceId: 'fw-bot' }],
      room: { id: 'room-1', folderWorkspaceId: 'fw-room', hostId: remoteHostId },
      folders: [roomHome, botHome],
      tabId: 'tab-room-1',
      target: { kind: 'environment', environmentId: 'env-remote-1' },
      hostId: remoteHostId,
      memberSessions: [{ botId: 'bot-1', sessionId: 'sess-1' }],
      sessionDirectoryKey,
      externalWorkspacePathsKey: JSON.stringify([[`worktree:${worktreeId}`, repoRoot]])
    })
    const memberCtx = hydrated.get('sess-1')
    expect(memberCtx).toBeDefined()
    const groupImageContext = nativeChatImageFileLinkContext({
      fileLinkContext: memberCtx!.fileLinkContext,
      runtimeContext: memberCtx!.runtimeContext,
      isVisible: true,
      sessionId: 'sess-1'
    })
    const imageLink = resolveNativeChatFileLink('./docs/架构图.png', groupImageContext)
    expect(imageLink).toEqual({
      absolutePath: `${packageDir}/docs/架构图.png`,
      line: null,
      column: null
    })

    // Remote runtime file routing must address relative to the workspace root, never truncating the subfolder.
    expect(getRemoteFileArgs(memberCtx!.runtimeContext, imageLink!.absolutePath)).toEqual({
      target: { kind: 'environment', environmentId: 'env-remote-1' },
      worktreeId,
      worktreeSelector: `id:${worktreeId}`,
      relativePath: 'packages/ui/docs/架构图.png'
    })

    const winState = makeBotChatState({
      botWorkspaceId: 'fw-bot-win',
      botHomePath: 'C:\\Users\\张三\\.orca\\bots\\architect',
      tabId: 'tab-bot-win',
      sessionId: 'sess-win',
      launchDirectory: 'd:\\Projects\\客户 项目\\web-app'
    })
    const winContext = resolveNativeChatFileLinkContext(winState, 'tab-bot-win')
    expect(resolveNativeChatFileLink('src/index.ts:12:3', winContext)).toEqual({
      absolutePath: 'D:/Projects/客户 项目/web-app/src/index.ts',
      line: 12,
      column: 3
    })
  })

  it('scopes @ file picker workspace lookup to the tab execution host and never crosses local and remote hosts', () => {
    const remoteHostId = toRuntimeExecutionHostId('env-remote-1')
    const sharedRepoPath = '/srv/monorepo'
    const sharedSubfolder = `${sharedRepoPath}/packages/web`
    const localWorktreeId = composeWorktreeId('repo-local', sharedRepoPath)
    const remoteWorktreeId = composeWorktreeId('repo-remote', sharedRepoPath)

    // Remote tab with only a local same-path checkout must return null instead of listing local files.
    const remoteWithoutRemoteRepo = makeBotChatState({
      botWorkspaceId: 'fw-remote-bot',
      botHomePath: '/home/bot/.orca/bots/architect',
      botHostId: remoteHostId,
      tabId: 'tab-remote',
      sessionId: 'sess-remote',
      launchDirectory: sharedSubfolder,
      repos: [{ id: 'repo-local', path: sharedRepoPath }],
      worktrees: [{ id: localWorktreeId, repoId: 'repo-local', path: sharedRepoPath }]
    })
    expect(resolveNativeChatMentionWorkspace(remoteWithoutRemoteRepo, 'tab-remote')).toBeNull()

    // Once the paired remote checkout is present on the same host, @ selects the remote checkout and formats subfolder tokens.
    const remoteWithBoth = makeBotChatState({
      botWorkspaceId: 'fw-remote-bot',
      botHomePath: '/home/bot/.orca/bots/architect',
      botHostId: remoteHostId,
      tabId: 'tab-remote',
      sessionId: 'sess-remote',
      launchDirectory: sharedSubfolder,
      repos: [
        { id: 'repo-local', path: sharedRepoPath },
        { id: 'repo-remote', path: sharedRepoPath, executionHostId: remoteHostId }
      ],
      worktrees: [
        { id: localWorktreeId, repoId: 'repo-local', path: sharedRepoPath },
        {
          id: remoteWorktreeId,
          repoId: 'repo-remote',
          path: sharedRepoPath,
          hostId: remoteHostId,
          runtimeOwnerEnvironmentId: 'env-remote-1'
        }
      ]
    })
    const target = resolveNativeChatMentionWorkspace(remoteWithBoth, 'tab-remote')
    expect(target).toEqual({
      worktreeId: remoteWorktreeId,
      rootPath: sharedRepoPath,
      sessionFolder: sharedSubfolder
    })
    expect(
      chatFolderFileReference('packages/web/src/App.tsx', target!.rootPath!, target!.sessionFolder!)
    ).toBe('@src/App.tsx')

    // Remote image previews also resolve through the containing workspace on the same host instead of failing on the bot home workspace.
    const imageState: Parameters<typeof resolveNativeChatImageRuntimeContext>[0] = {
      ...remoteWithBoth,
      unifiedTabsByWorktree: remoteWithBoth.unifiedTabsByWorktree ?? {},
      structuredSessionLaunchDirectoryByTabId:
        remoteWithBoth.structuredSessionLaunchDirectoryByTabId ?? {},
      runtimeEnvironments: [
        {
          id: 'env-remote-1',
          name: 'Remote',
          createdAt: 1,
          updatedAt: 1,
          pairingRevision: 7,
          lastUsedAt: null,
          runtimeId: null,
          endpoints: [
            {
              id: 'ep-1',
              kind: 'websocket',
              label: 'Direct',
              endpoint: 'wss://remote.example:443'
            }
          ],
          preferredEndpointId: 'ep-1'
        }
      ],
      runtimeEnvironmentCatalogHydrated: true,
      removedRuntimeEnvironmentIds: new Set<string>(),
      sshConnectionStates: new Map(),
      sshStateByEnvironment: new Map(),
      activeWorktreeId: null,
      activeWorkspaceExecutionHostId: null,
      restoredRuntimeHostIdByWorkspaceSessionKey: {}
    }
    const imageRuntimeContext = resolveNativeChatImageRuntimeContext(imageState, 'tab-remote')
    expect(imageRuntimeContext).toMatchObject({
      target: { kind: 'environment', environmentId: 'env-remote-1' },
      worktreeId: remoteWorktreeId,
      worktreePath: sharedRepoPath
    })
    const imageLinkContext = nativeChatImageFileLinkContext({
      fileLinkContext: resolveNativeChatFileLinkContext(remoteWithBoth, 'tab-remote'),
      runtimeContext: imageRuntimeContext,
      isVisible: true,
      sessionId: 'sess-remote'
    })
    const remoteImage = resolveNativeChatFileLink('./assets/diagram.png', imageLinkContext)
    expect(getRemoteFileArgs(imageRuntimeContext!, remoteImage!.absolutePath)).toEqual({
      target: { kind: 'environment', environmentId: 'env-remote-1' },
      worktreeId: remoteWorktreeId,
      worktreeSelector: `id:${remoteWorktreeId}`,
      relativePath: 'packages/web/assets/diagram.png'
    })
  })

  it('preserves full HostAuthority (including nested SSH) and host-qualified folder rows when resolving external workspaces', () => {
    const remoteHostId = toRuntimeExecutionHostId('env-remote-1')
    const baseState = makeBotChatState({
      botWorkspaceId: 'fw-remote-bot',
      botHomePath: '/home/bot/.orca/bots/architect',
      botHostId: remoteHostId,
      tabId: 'tab-remote',
      sessionId: 'sess-remote',
      launchDirectory: '/srv/project/sub'
    })
    const nestedSshFolder = {
      id: 'fw-nested-ssh',
      projectGroupId: 'pg-ssh',
      name: 'Nested SSH Project',
      folderPath: '/srv/project',
      executionHostId: remoteHostId,
      connectionId: 'box',
      linkedTask: null,
      comment: '',
      isPinned: false,
      isArchived: false,
      isUnread: false,
      sortOrder: 0,
      lastActivityAt: 1,
      createdAt: 1,
      updatedAt: 1
    }
    const localTwinFolder = {
      ...nestedSshFolder,
      id: 'fw-twin',
      name: 'Twin Project',
      folderPath: '/srv/twin',
      executionHostId: undefined,
      connectionId: null
    }
    const remoteTwinFolder = {
      ...nestedSshFolder,
      id: 'fw-twin',
      name: 'Twin Project',
      folderPath: '/remote/twin',
      executionHostId: remoteHostId,
      connectionId: null
    }
    const fullState: Parameters<typeof resolveNativeChatImageRuntimeContext>[0] = {
      ...baseState,
      folderWorkspaces: [
        ...baseState.folderWorkspaces,
        nestedSshFolder,
        localTwinFolder,
        remoteTwinFolder
      ],
      unifiedTabsByWorktree: baseState.unifiedTabsByWorktree ?? {},
      structuredSessionLaunchDirectoryByTabId:
        baseState.structuredSessionLaunchDirectoryByTabId ?? {},
      runtimeEnvironments: [
        {
          id: 'env-remote-1',
          name: 'Remote',
          createdAt: 1,
          updatedAt: 1,
          pairingRevision: 7,
          lastUsedAt: null,
          runtimeId: null,
          endpoints: [
            {
              id: 'ep-1',
              kind: 'websocket',
              label: 'Direct',
              endpoint: 'wss://remote.example:443'
            }
          ],
          preferredEndpointId: 'ep-1'
        }
      ],
      runtimeEnvironmentCatalogHydrated: true,
      removedRuntimeEnvironmentIds: new Set<string>(),
      sshConnectionStates: new Map(),
      sshStateByEnvironment: new Map([
        [
          'env-remote-1',
          {
            connectionStates: new Map([
              [
                'box',
                {
                  targetId: 'box',
                  status: 'connected' as const,
                  error: null,
                  reconnectAttempt: 0,
                  connectionGeneration: 9
                }
              ]
            ]),
            targetLabels: new Map(),
            targetGenerations: new Map(),
            removedTargetLabels: new Map(),
            targetsHydrated: true
          }
        ]
      ]),
      activeWorktreeId: 'folder:fw-twin',
      activeWorkspaceExecutionHostId: remoteHostId,
      restoredRuntimeHostIdByWorkspaceSessionKey: {}
    }

    // Server-local session on runtime:env-remote-1 in /srv/project/sub must NOT switch to nested ssh:box folder /srv/project.
    expect(resolveNativeChatMentionWorkspace(fullState, 'tab-remote')).toBeNull()
    expect(resolveNativeChatImageRuntimeContext(fullState, 'tab-remote')).toMatchObject({
      target: { kind: 'environment', environmentId: 'env-remote-1' },
      worktreeId: 'folder:fw-remote-bot',
      worktreePath: '/home/bot/.orca/bots/architect',
      expectedExecutionHostId: 'local'
    })

    // A nested ssh:box session on runtime:env-remote-1 DOES match the nested ssh:box folder.
    const sshSessionState: typeof fullState = {
      ...fullState,
      folderWorkspaces: [
        { ...baseState.folderWorkspaces[0]!, connectionId: 'box' },
        nestedSshFolder,
        localTwinFolder,
        remoteTwinFolder
      ]
    }
    expect(resolveNativeChatMentionWorkspace(sshSessionState, 'tab-remote')).toEqual({
      worktreeId: 'folder:fw-nested-ssh',
      rootPath: '/srv/project',
      sessionFolder: '/srv/project/sub'
    })
    expect(resolveNativeChatImageRuntimeContext(sshSessionState, 'tab-remote')).toMatchObject({
      target: { kind: 'environment', environmentId: 'env-remote-1' },
      worktreeId: 'folder:fw-nested-ssh',
      worktreePath: '/srv/project',
      expectedExecutionHostId: 'ssh:box',
      expectedSshConnectionGeneration: 9
    })

    // Twin folder:fw-twin selected on runtime:env-remote-1 must never pair local /srv/twin with remote folder:fw-twin.
    const twinLocalPathState: typeof fullState = {
      ...fullState,
      structuredSessionLaunchDirectoryByTabId: {
        'tab-remote': { sessionId: 'sess-remote', launchDirectory: '/srv/twin/pkg' }
      }
    }
    expect(resolveNativeChatMentionWorkspace(twinLocalPathState, 'tab-remote')).toBeNull()
    expect(resolveNativeChatImageRuntimeContext(twinLocalPathState, 'tab-remote')).toMatchObject({
      worktreeId: 'folder:fw-remote-bot',
      worktreePath: '/home/bot/.orca/bots/architect',
      expectedExecutionHostId: 'local'
    })

    const twinRemotePathState: typeof fullState = {
      ...fullState,
      structuredSessionLaunchDirectoryByTabId: {
        'tab-remote': { sessionId: 'sess-remote', launchDirectory: '/remote/twin/pkg' }
      }
    }
    expect(resolveNativeChatMentionWorkspace(twinRemotePathState, 'tab-remote')).toEqual({
      worktreeId: 'folder:fw-twin',
      rootPath: '/remote/twin',
      sessionFolder: '/remote/twin/pkg'
    })
    expect(resolveNativeChatImageRuntimeContext(twinRemotePathState, 'tab-remote')).toMatchObject({
      target: { kind: 'environment', environmentId: 'env-remote-1' },
      worktreeId: 'folder:fw-twin',
      worktreePath: '/remote/twin',
      expectedExecutionHostId: 'local'
    })
  })
})
