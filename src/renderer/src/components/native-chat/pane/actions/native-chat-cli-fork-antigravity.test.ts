import { afterEach, describe, expect, it } from 'vitest'
import { createExecutionHostSelector } from './NativeChatResumeInCliButton'
import { aiVaultSessionCliForkWorktreeId } from '@/components/right-sidebar/ai-vault/session-actions/ai-vault-session-cli-fork'
import { resolveNativeChatCliForkIdentity } from '@/components/tab-bar/session-actions/tab-session-history-switch'
import { buildAiVaultCliForkStartupForWorktree } from '@/lib/agent-session/resume/history/ai-vault-session-fork-startup'
import { useAppStore } from '@/store'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import { createGlobalSettingsFixture } from '../../../../../../shared/settings/global-settings-test-fixture'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { AppState } from '@/store/types'

afterEach(() => {
  useAppStore.setState({ runtimeStatusByEnvironmentId: new Map() })
})

const makeFolder = (
  id: string,
  groupId: string,
  folderPath: string,
  hostId: ExecutionHostId
): FolderWorkspace => ({
  id,
  projectGroupId: groupId,
  name: id,
  folderPath,
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 1,
  createdAt: 1,
  updatedAt: 1,
  executionHostId: hostId
})

const makeGroup = (id: string, parentPath: string, hostId: ExecutionHostId): ProjectGroup => ({
  id,
  name: id,
  parentPath,
  parentGroupId: null,
  createdFrom: 'folder-scan',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 1,
  updatedAt: 1,
  executionHostId: hostId
})

function makeState(overrides: Partial<AppState> = {}): AppState {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only workspace/project/settings/runtimeStatus fields read by Native Chat CLI fork selectors.
  return {
    activeRepoId: 'repo-1',
    activeWorktreeId: 'repo-1::/Users/ada/repo',
    repos: [
      {
        id: 'repo-1',
        path: '/Users/ada/repo',
        projectGroupId: null,
        displayName: 'repo',
        badgeColor: '#3b82f6',
        addedAt: 1,
        connectionId: null,
        executionHostId: LOCAL_EXECUTION_HOST_ID
      }
    ],
    worktreesByRepo: {
      'repo-1': [
        {
          id: 'repo-1::/Users/ada/repo',
          repoId: 'repo-1',
          path: '/Users/ada/repo',
          head: 'abc',
          branch: 'main',
          isBare: false,
          isMainWorktree: true,
          displayName: 'main',
          comment: '',
          linkedIssue: null,
          linkedPR: null,
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 1
        }
      ]
    },
    folderWorkspaces: [],
    projectGroups: [],
    projects: [],
    settings: createGlobalSettingsFixture(),
    runtimeStatusByEnvironmentId: new Map(),
    ...overrides
  } as unknown as AppState
}

describe('Antigravity Native Chat Continue in terminal UI gate', () => {
  it('enables Continue in terminal on POSIX and double-slash POSIX paths while keeping Session History rows unchanged', () => {
    const doubleSlashId = 'repo-1:://Users/ada/repo'
    const state = makeState({
      activeWorktreeId: doubleSlashId,
      worktreesByRepo: {
        'repo-1': [
          {
            ...makeState().worktreesByRepo['repo-1']![0]!,
            id: doubleSlashId,
            path: '//Users/ada/repo'
          }
        ]
      }
    })
    expect(
      resolveNativeChatCliForkIdentity(state, {
        tab: { id: 'tab-1', worktreeId: doubleSlashId },
        nativeChat: { sessionId: 'chat-1', agent: 'antigravity' }
      })
    ).toEqual({
      workspaceId: doubleSlashId,
      sessionId: 'chat-1',
      executionHostScope: LOCAL_EXECUTION_HOST_ID
    })
    expect(
      aiVaultSessionCliForkWorktreeId(
        {
          agent: 'antigravity',
          sessionId: 'conv-1',
          filePath:
            '/Users/ada/.gemini/antigravity-cli/brain/conv-1/.system_generated/logs/transcript.jsonl',
          structuredSession: { sessionId: 'chat-1', workspaceId: doubleSlashId }
        },
        { worktreeId: doubleSlashId, disabled: false }
      )
    ).toBeNull()
  })

  it('invalidates createExecutionHostSelector across Windows WSL project preferences, settings, and paired runtime shell updates', () => {
    const winWorktreeId = 'repo-win::C:\\workspace\\repo'
    const localFolderKey = folderWorkspaceKey('fw-local')
    const winFolderKey = folderWorkspaceKey('fw-rt')
    const baseWin = makeState({
      activeRepoId: 'repo-win',
      activeWorktreeId: winWorktreeId,
      repos: [
        {
          id: 'repo-win',
          path: 'C:\\workspace\\repo',
          projectGroupId: null,
          displayName: 'repo-win',
          badgeColor: '#3b82f6',
          addedAt: 1,
          connectionId: null,
          executionHostId: LOCAL_EXECUTION_HOST_ID
        }
      ],
      worktreesByRepo: {
        'repo-win': [
          {
            ...makeState().worktreesByRepo['repo-1']![0]!,
            id: winWorktreeId,
            repoId: 'repo-win',
            path: 'C:\\workspace\\repo'
          }
        ]
      },
      folderWorkspaces: [
        makeFolder('fw-local', 'grp-1', 'C:\\local\\folder', LOCAL_EXECUTION_HOST_ID)
      ],
      projectGroups: [makeGroup('grp-1', 'C:\\local', LOCAL_EXECUTION_HOST_ID)]
    })

    const selectWorktree = createExecutionHostSelector(
      'tab-win',
      winWorktreeId,
      'chat-win',
      'antigravity'
    )
    expect(selectWorktree(baseWin)).toBe(LOCAL_EXECUTION_HOST_ID)
    expect(
      selectWorktree({
        ...baseWin,
        projects: [
          {
            id: 'proj-win',
            displayName: 'proj-win',
            badgeColor: '#3b82f6',
            sourceRepoIds: ['repo-win'],
            createdAt: 1,
            updatedAt: 1,
            localWindowsRuntimePreference: { kind: 'wsl', distro: 'Ubuntu' }
          }
        ]
      })
    ).toBeNull()

    const selectLocalFolder = createExecutionHostSelector(
      'tab-fw',
      localFolderKey,
      'chat-fw',
      'antigravity'
    )
    expect(selectLocalFolder(baseWin)).toBe(LOCAL_EXECUTION_HOST_ID)
    expect(
      selectLocalFolder({
        ...baseWin,
        settings: createGlobalSettingsFixture({ terminalWindowsShell: 'wsl.exe' })
      })
    ).toBeNull()

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies verified status fields read by lastVerifiedRuntimeStatus.
    const runtimePowerShellStatuses = new Map([
      [
        'env-win',
        {
          checkedAt: 1,
          status: {
            platform: 'win32' as const,
            terminalWindowsShell: 'powershell.exe',
            capabilities: []
          }
        }
      ]
    ]) as unknown as AppState['runtimeStatusByEnvironmentId']
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies verified status fields read by lastVerifiedRuntimeStatus.
    const runtimeWslStatuses = new Map([
      [
        'env-win',
        {
          checkedAt: 2,
          status: { platform: 'win32' as const, terminalWindowsShell: 'wsl.exe', capabilities: [] }
        }
      ]
    ]) as unknown as AppState['runtimeStatusByEnvironmentId']
    useAppStore.setState({ runtimeStatusByEnvironmentId: runtimePowerShellStatuses })

    const runtimeFolderState = makeState({
      activeWorktreeId: winFolderKey,
      folderWorkspaces: [makeFolder('fw-rt', 'grp-rt', 'C:\\peer\\folder', 'runtime:env-win')],
      projectGroups: [makeGroup('grp-rt', 'C:\\peer', 'runtime:env-win')],
      runtimeStatusByEnvironmentId: runtimePowerShellStatuses
    })

    const selectRuntime = createExecutionHostSelector(
      'tab-rt',
      winFolderKey,
      'chat-rt',
      'antigravity'
    )
    expect(selectRuntime(runtimeFolderState)).toBe('runtime:env-win')
    expect(
      selectRuntime({ ...runtimeFolderState, runtimeStatusByEnvironmentId: runtimeWslStatuses })
    ).toBeNull()

    const cmdStartup = buildAiVaultCliForkStartupForWorktree({
      state: runtimeFolderState,
      worktreeId: winFolderKey,
      session: {
        agent: 'antigravity',
        sessionId: 'conv-rt',
        filePath: 'C:\\Users\\ada\\transcript.jsonl',
        cwd: 'C:\\peer\\folder',
        codexHome: null,
        executionHostId: 'runtime:env-win',
        executionHostPlatform: 'win32'
      },
      copied: false,
      owner: null,
      settings: createGlobalSettingsFixture({
        terminalWindowsShell: 'cmd.exe',
        agentPermissionDefault: 'own'
      })
    })
    expect(cmdStartup?.command).toContain('agy --add-dir "C:\\Users\\ada"')
  })

  it('preserves baseline CLI fork behavior for non-Antigravity agents across WSL UNC workspaces and WSL shells', () => {
    const wslUncWorktreeId = 'repo-wsl::\\\\wsl.localhost\\Ubuntu\\home\\ada\\repo'
    const winFolderKey = folderWorkspaceKey('fw-claude-win')
    const wslState = makeState({
      activeRepoId: 'repo-wsl',
      activeWorktreeId: wslUncWorktreeId,
      repos: [
        {
          id: 'repo-wsl',
          path: '\\\\wsl.localhost\\Ubuntu\\home\\ada\\repo',
          projectGroupId: null,
          displayName: 'repo-wsl',
          badgeColor: '#3b82f6',
          addedAt: 1,
          connectionId: null,
          executionHostId: LOCAL_EXECUTION_HOST_ID
        }
      ],
      worktreesByRepo: {
        'repo-wsl': [
          {
            ...makeState().worktreesByRepo['repo-1']![0]!,
            id: wslUncWorktreeId,
            repoId: 'repo-wsl',
            path: '\\\\wsl.localhost\\Ubuntu\\home\\ada\\repo'
          }
        ]
      },
      folderWorkspaces: [
        makeFolder('fw-claude-win', 'grp-claude-win', 'C:\\local\\repo', LOCAL_EXECUTION_HOST_ID)
      ],
      projectGroups: [makeGroup('grp-claude-win', 'C:\\local', LOCAL_EXECUTION_HOST_ID)],
      settings: createGlobalSettingsFixture({ terminalWindowsShell: 'wsl.exe' })
    })

    expect(
      resolveNativeChatCliForkIdentity(wslState, {
        tab: { id: 'tab-agy-unc', worktreeId: wslUncWorktreeId },
        nativeChat: { sessionId: 'chat-agy', agent: 'antigravity' }
      })
    ).toBeNull()
    expect(
      resolveNativeChatCliForkIdentity(wslState, {
        tab: { id: 'tab-claude-unc', worktreeId: wslUncWorktreeId },
        nativeChat: { sessionId: 'chat-claude-unc', agent: 'claude' }
      })
    ).toEqual({
      workspaceId: wslUncWorktreeId,
      sessionId: 'chat-claude-unc',
      executionHostScope: LOCAL_EXECUTION_HOST_ID
    })
    expect(
      resolveNativeChatCliForkIdentity(wslState, {
        tab: { id: 'tab-claude-win', worktreeId: winFolderKey },
        nativeChat: { sessionId: 'chat-claude-win', agent: 'claude' }
      })
    ).toEqual({
      workspaceId: winFolderKey,
      sessionId: 'chat-claude-win',
      executionHostScope: LOCAL_EXECUTION_HOST_ID
    })

    const wslSettings = createGlobalSettingsFixture({
      terminalWindowsShell: 'wsl.exe',
      agentPermissionDefault: 'own'
    })
    const claudeUncFork = buildAiVaultCliForkStartupForWorktree({
      state: wslState,
      worktreeId: wslUncWorktreeId,
      session: {
        agent: 'claude',
        sessionId: '00000000-0000-4000-8000-000000000001',
        filePath: '/home/ada/.claude/projects/repo/00000000-0000-4000-8000-000000000001.jsonl',
        cwd: '/home/ada/repo',
        codexHome: null,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        executionHostPlatform: 'linux'
      },
      copied: false,
      owner: null,
      settings: wslSettings
    })
    expect(claudeUncFork?.command).toContain('--resume')
    expect(claudeUncFork?.command).toContain('--fork-session')

    const claudeWinWslShellFork = buildAiVaultCliForkStartupForWorktree({
      state: wslState,
      worktreeId: winFolderKey,
      session: {
        agent: 'claude',
        sessionId: '00000000-0000-4000-8000-000000000002',
        filePath: 'C:\\Users\\ada\\.claude\\projects\\repo\\session.jsonl',
        cwd: 'C:\\local\\repo',
        codexHome: null,
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        executionHostPlatform: 'win32'
      },
      copied: false,
      owner: null,
      settings: wslSettings
    })
    expect(claudeWinWslShellFork?.command).toContain('--resume')
    expect(claudeWinWslShellFork?.command).toContain('--fork-session')
  })
})
