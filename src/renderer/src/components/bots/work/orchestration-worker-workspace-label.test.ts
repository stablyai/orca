import { describe, expect, it } from 'vitest'
import type { AppState } from '@/store/types'
import {
  resolveBotChatTreeWorkerExecutionHostId,
  resolveOrchestrationWorkerExecutionHostId,
  selectOrchestrationWorkerWorkspaceBranch,
  selectOrchestrationWorkerWorkspaceLabel
} from './orchestration-worker-workspace-label'
import {
  LOCAL_EXECUTION_HOST_ID,
  UNRESOLVED_OWNER_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'

function makeRepo(overrides: Partial<Repo> = {}): Repo {
  return {
    id: 'repo-1',
    path: '/workspace/repo',
    displayName: 'repo',
    badgeColor: '#000',
    addedAt: 0,
    ...overrides
  }
}

function makeWorktree(overrides: Partial<Worktree> = {}): Worktree {
  return {
    id: 'repo-1::/workspace/repo',
    repoId: 'repo-1',
    path: '/workspace/repo',
    head: 'abc123',
    branch: 'main',
    isBare: false,
    isMainWorktree: true,
    displayName: 'Local Copy',
    comment: '',
    linkedIssue: null,
    linkedLinearIssue: null,
    linkedPR: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    ...overrides
  }
}

function makeFolder(overrides: Partial<FolderWorkspace> = {}): FolderWorkspace {
  return {
    id: 'shared-folder',
    projectGroupId: 'group-1',
    name: 'Local Folder',
    folderPath: '/workspace/folder',
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    createdAt: 0,
    updatedAt: 0,
    ...overrides
  }
}

function makeGroup(overrides: Partial<ProjectGroup> = {}): ProjectGroup {
  return {
    id: 'group-1',
    name: 'Group',
    parentPath: null,
    parentGroupId: null,
    createdFrom: 'manual',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 0,
    updatedAt: 0,
    ...overrides
  }
}

type TestLookupState = Pick<
  AppState,
  'repos' | 'worktreesByRepo' | 'folderWorkspaces' | 'projectGroups'
>

function makeState(overrides: Partial<TestLookupState> = {}): TestLookupState {
  return {
    repos: [],
    worktreesByRepo: {},
    folderWorkspaces: [],
    projectGroups: [],
    ...overrides
  }
}

describe('orchestration-worker-workspace-label', () => {
  it('resolves session worker execution host relative to answering target and fails closed when unaddressable', () => {
    expect(resolveOrchestrationWorkerExecutionHostId({ host: 'local' }, { kind: 'local' })).toBe(
      'local'
    )
    expect(
      resolveOrchestrationWorkerExecutionHostId(
        { host: 'local' },
        { kind: 'environment', environmentId: 'env-b' }
      )
    ).toBe('runtime:env-b')
    expect(
      resolveOrchestrationWorkerExecutionHostId(
        { host: 'remote', hostEnvironmentId: 'env-b' },
        { kind: 'local' }
      )
    ).toBe('runtime:env-b')
    expect(
      resolveOrchestrationWorkerExecutionHostId(
        { host: 'remote', hostEnvironmentId: 'wsl:Ubuntu' },
        { kind: 'local' }
      )
    ).toBe('runtime:wsl%3AUbuntu')
    // Older host omitting hostEnvironmentId or remote-from-paired-server must fail closed.
    expect(
      resolveOrchestrationWorkerExecutionHostId({ host: 'remote' }, { kind: 'local' })
    ).toBeNull()
    expect(
      resolveOrchestrationWorkerExecutionHostId(
        { host: 'remote', hostEnvironmentId: '   ' },
        { kind: 'local' }
      )
    ).toBeNull()
    expect(
      resolveOrchestrationWorkerExecutionHostId(
        { host: 'remote', hostEnvironmentId: 'env-c' },
        { kind: 'environment', environmentId: 'env-b' }
      )
    ).toBeNull()
  })

  it('resolves bot chat-tree worker execution host and fails closed for older, foreign, or unrecognized hosts', () => {
    expect(
      resolveBotChatTreeWorkerExecutionHostId({ host: 'local' }, LOCAL_EXECUTION_HOST_ID)
    ).toBe('local')
    expect(resolveBotChatTreeWorkerExecutionHostId({ host: 'local' }, 'runtime:env-b')).toBe(
      'runtime:env-b'
    )
    expect(
      resolveBotChatTreeWorkerExecutionHostId(
        { host: 'remote', hostId: 'runtime:env-b' },
        LOCAL_EXECUTION_HOST_ID
      )
    ).toBe('runtime:env-b')
    expect(
      resolveBotChatTreeWorkerExecutionHostId({ host: 'remote' }, LOCAL_EXECUTION_HOST_ID)
    ).toBeNull()
    expect(
      resolveBotChatTreeWorkerExecutionHostId(
        { host: 'remote', hostId: 'local' },
        LOCAL_EXECUTION_HOST_ID
      )
    ).toBeNull()
    expect(
      resolveBotChatTreeWorkerExecutionHostId(
        { host: 'remote', hostId: 'runtime:env-c' },
        'runtime:env-b'
      )
    ).toBeNull()
    // Older-host dispatch rows omit both `host` and `hostId` and must fail closed.
    expect(resolveBotChatTreeWorkerExecutionHostId({}, LOCAL_EXECUTION_HOST_ID)).toBeNull()
    expect(resolveBotChatTreeWorkerExecutionHostId({}, 'runtime:env-b')).toBeNull()
    // Non-runtime hostId without `host` must not bypass paired nested-SSH isolation.
    expect(
      resolveBotChatTreeWorkerExecutionHostId({ hostId: 'ssh:nested' }, LOCAL_EXECUTION_HOST_ID)
    ).toBeNull()
    // Unrecognized host values must fail closed even on non-dispatch rows.
    expect(
      resolveBotChatTreeWorkerExecutionHostId(
        {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: simulates an unrecognized wire host value to verify fail-closed handling.
          host: 'future' as 'local',
          note: 'handed-over'
        },
        LOCAL_EXECUTION_HOST_ID
      )
    ).toBeNull()
    // Non-dispatch rows legitimately omit `host`.
    expect(
      resolveBotChatTreeWorkerExecutionHostId(
        { note: 'handed-over', hostId: 'runtime:env-b' },
        LOCAL_EXECUTION_HOST_ID
      )
    ).toBe('runtime:env-b')
    expect(
      resolveBotChatTreeWorkerExecutionHostId(
        { note: 'handed-over', hostId: 'runtime:env-c' },
        'runtime:env-b'
      )
    ).toBeNull()
    expect(resolveBotChatTreeWorkerExecutionHostId({ note: 'handed-over' }, 'runtime:env-b')).toBe(
      'runtime:env-b'
    )
    expect(
      resolveBotChatTreeWorkerExecutionHostId(
        { note: 'automation-terminal', run: { automationId: 'a1', runId: 'r1' } },
        'runtime:env-b'
      )
    ).toBe('runtime:env-b')
  })

  it('selects paired computer worktree label and branch despite colliding local worktree', () => {
    const worktreeId = 'repo-1::/workspace/repo'
    const state = makeState({
      repos: [makeRepo(), makeRepo({ executionHostId: 'runtime:env-b' })],
      worktreesByRepo: {
        'repo-1': [
          makeWorktree({
            displayName: 'Computer A Worktree',
            branch: 'feat/local',
            hostId: 'local'
          }),
          makeWorktree({
            displayName: 'Computer B Worktree',
            branch: 'feat/remote',
            hostId: 'runtime:env-b',
            runtimeOwnerEnvironmentId: 'env-b'
          })
        ]
      }
    })

    expect(selectOrchestrationWorkerWorkspaceLabel(state, worktreeId, 'runtime:env-b')).toBe(
      'Computer B Worktree'
    )
    expect(selectOrchestrationWorkerWorkspaceBranch(state, worktreeId, 'runtime:env-b')).toBe(
      'feat/remote'
    )
    expect(selectOrchestrationWorkerWorkspaceLabel(state, worktreeId, 'local')).toBe(
      'Computer A Worktree'
    )
    expect(selectOrchestrationWorkerWorkspaceBranch(state, worktreeId, 'local')).toBe('feat/local')
  })

  it('preserves direct SSH worktree and folder lookup for local-runtime workers while failing closed on local/SSH collisions', () => {
    const worktreeId = 'repo-1::/workspace/repo'
    const state = makeState({
      repos: [
        makeRepo({ connectionId: 'box', executionHostId: 'ssh:box' }),
        makeRepo({ executionHostId: 'runtime:env-b' })
      ],
      worktreesByRepo: {
        'repo-1': [
          makeWorktree({
            displayName: 'Direct SSH Worktree',
            branch: 'feat/ssh',
            hostId: 'ssh:box'
          }),
          makeWorktree({
            displayName: 'Paired Server Worktree',
            branch: 'feat/paired',
            hostId: 'runtime:env-b',
            runtimeOwnerEnvironmentId: 'env-b'
          })
        ]
      },
      projectGroups: [
        makeGroup({ connectionId: 'box', executionHostId: 'ssh:box' }),
        makeGroup({ executionHostId: 'runtime:env-b' })
      ],
      folderWorkspaces: [
        makeFolder({ name: 'Direct SSH Folder', connectionId: 'box', executionHostId: 'ssh:box' }),
        makeFolder({ name: 'Paired Server Folder', executionHostId: 'runtime:env-b' })
      ]
    })

    expect(selectOrchestrationWorkerWorkspaceLabel(state, worktreeId, 'local')).toBe(
      'Direct SSH Worktree'
    )
    expect(selectOrchestrationWorkerWorkspaceBranch(state, worktreeId, 'local')).toBe('feat/ssh')
    expect(selectOrchestrationWorkerWorkspaceLabel(state, 'folder:shared-folder', 'local')).toBe(
      'Direct SSH Folder'
    )
    expect(selectOrchestrationWorkerWorkspaceLabel(state, worktreeId, 'runtime:env-b')).toBe(
      'Paired Server Worktree'
    )
    expect(
      selectOrchestrationWorkerWorkspaceLabel(state, 'folder:shared-folder', 'runtime:env-b')
    ).toBe('Paired Server Folder')

    // Ambiguous local + direct SSH collision on the same local runtime must fail closed.
    const collidingLocalAndSsh = makeState({
      repos: [makeRepo(), makeRepo({ connectionId: 'box', executionHostId: 'ssh:box' })],
      worktreesByRepo: {
        'repo-1': [
          makeWorktree({ displayName: 'Local Copy', branch: 'feat/local', hostId: 'local' }),
          makeWorktree({ displayName: 'SSH Copy', branch: 'feat/ssh', hostId: 'ssh:box' })
        ]
      },
      folderWorkspaces: [
        makeFolder({ name: 'Local Folder', executionHostId: 'local' }),
        makeFolder({ name: 'SSH Folder', executionHostId: 'ssh:box' })
      ]
    })
    expect(
      selectOrchestrationWorkerWorkspaceLabel(collidingLocalAndSsh, worktreeId, 'local')
    ).toBeNull()
    expect(
      selectOrchestrationWorkerWorkspaceBranch(collidingLocalAndSsh, worktreeId, 'local')
    ).toBeNull()
    expect(
      selectOrchestrationWorkerWorkspaceLabel(collidingLocalAndSsh, 'folder:shared-folder', 'local')
    ).toBeNull()
  })

  it('selects host-qualified folder workspace label when folder IDs collide across computers and fails closed on non-local group conflicts', () => {
    const state = makeState({
      projectGroups: [makeGroup(), makeGroup({ executionHostId: 'runtime:env-b' })],
      folderWorkspaces: [
        makeFolder({ name: 'Computer A Folder' }),
        makeFolder({ name: 'Computer B Folder', executionHostId: 'runtime:env-b' })
      ]
    })

    expect(
      selectOrchestrationWorkerWorkspaceLabel(state, 'folder:shared-folder', 'runtime:env-b')
    ).toBe('Computer B Folder')
    expect(selectOrchestrationWorkerWorkspaceLabel(state, 'folder:shared-folder', 'local')).toBe(
      'Computer A Folder'
    )
    expect(
      selectOrchestrationWorkerWorkspaceBranch(state, 'folder:shared-folder', 'runtime:env-b')
    ).toBeNull()

    // Unstamped folder whose projectGroupId spans two remote hosts (no local group) must NOT collapse to local.
    const conflictingRemoteGroups = makeState({
      projectGroups: [
        makeGroup({ executionHostId: 'runtime:env-b' }),
        makeGroup({ executionHostId: 'runtime:env-c' })
      ],
      folderWorkspaces: [makeFolder({ name: 'Ambiguous Folder' })]
    })
    expect(
      selectOrchestrationWorkerWorkspaceLabel(
        conflictingRemoteGroups,
        'folder:shared-folder',
        'local'
      )
    ).toBeNull()
    expect(
      selectOrchestrationWorkerWorkspaceLabel(
        conflictingRemoteGroups,
        'folder:shared-folder',
        'runtime:env-b'
      )
    ).toBeNull()
  })

  it('fails closed when the paired computer worktree or folder is uncached, malformed, or ambiguously owned', () => {
    const worktreeId = 'repo-1::/workspace/repo'
    const state = makeState({
      repos: [makeRepo()],
      worktreesByRepo: {
        'repo-1': [makeWorktree({ displayName: 'Computer A Worktree', branch: 'feat/local' })]
      },
      projectGroups: [makeGroup()],
      folderWorkspaces: [makeFolder({ name: 'Computer A Folder' })]
    })

    expect(selectOrchestrationWorkerWorkspaceLabel(state, worktreeId, 'runtime:env-b')).toBeNull()
    expect(selectOrchestrationWorkerWorkspaceBranch(state, worktreeId, 'runtime:env-b')).toBeNull()
    expect(
      selectOrchestrationWorkerWorkspaceLabel(state, 'folder:shared-folder', 'runtime:env-b')
    ).toBeNull()
    expect(selectOrchestrationWorkerWorkspaceLabel(state, worktreeId, null)).toBeNull()
    expect(selectOrchestrationWorkerWorkspaceBranch(state, worktreeId, null)).toBeNull()
    expect(
      selectOrchestrationWorkerWorkspaceLabel(state, worktreeId, UNRESOLVED_OWNER_HOST_ID)
    ).toBeNull()

    // Corrupt hostId and mixed non-local repo owners on unstamped worktrees must fail closed.
    const corruptAndMixed = makeState({
      repos: [
        makeRepo({ connectionId: 'box', executionHostId: 'ssh:box' }),
        makeRepo({ executionHostId: 'runtime:env-b' })
      ],
      worktreesByRepo: {
        'repo-1': [makeWorktree({ displayName: 'Ambiguous Unstamped', branch: 'feat/x' })],
        'repo-2': [
          makeWorktree({
            id: 'repo-2::/workspace/bad',
            repoId: 'repo-2',
            displayName: 'Corrupt Host',
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: simulates a malformed persisted hostId to verify fail-closed handling.
            hostId: 'corrupt' as ExecutionHostId
          })
        ]
      }
    })
    expect(selectOrchestrationWorkerWorkspaceLabel(corruptAndMixed, worktreeId, 'local')).toBeNull()
    expect(
      selectOrchestrationWorkerWorkspaceLabel(corruptAndMixed, 'repo-2::/workspace/bad', 'local')
    ).toBeNull()
  })

  it('canonicalizes WSL host spellings and keeps paired nested-SSH isolated from local lookups', () => {
    const worktreeId = 'repo-1::/workspace/repo'
    const state = makeState({
      repos: [
        makeRepo({ executionHostId: 'runtime:wsl:Ubuntu' }),
        makeRepo({ connectionId: 'nested', executionHostId: 'runtime:env-b' })
      ],
      worktreesByRepo: {
        'repo-1': [
          makeWorktree({
            displayName: 'WSL Worktree',
            branch: 'feat/wsl',
            hostId: 'runtime:wsl:Ubuntu'
          }),
          makeWorktree({
            displayName: 'Paired Nested SSH',
            branch: 'feat/nested',
            hostId: 'ssh:nested',
            runtimeOwnerEnvironmentId: 'env-b'
          })
        ]
      },
      projectGroups: [
        makeGroup({ executionHostId: 'runtime:wsl:Ubuntu' }),
        makeGroup({ executionHostId: 'runtime:wsl%3AUbuntu' })
      ],
      folderWorkspaces: [
        makeFolder({ name: 'WSL Folder' }),
        makeFolder({
          name: 'Paired Nested Folder',
          connectionId: 'nested',
          executionHostId: 'runtime:env-b'
        })
      ]
    })

    expect(selectOrchestrationWorkerWorkspaceLabel(state, worktreeId, 'runtime:wsl%3AUbuntu')).toBe(
      'WSL Worktree'
    )
    expect(
      selectOrchestrationWorkerWorkspaceBranch(state, worktreeId, 'runtime:wsl%3AUbuntu')
    ).toBe('feat/wsl')
    expect(
      selectOrchestrationWorkerWorkspaceLabel(state, 'folder:shared-folder', 'runtime:wsl%3AUbuntu')
    ).toBe('WSL Folder')
    expect(selectOrchestrationWorkerWorkspaceLabel(state, worktreeId, 'runtime:env-b')).toBe(
      'Paired Nested SSH'
    )
    expect(selectOrchestrationWorkerWorkspaceBranch(state, worktreeId, 'runtime:env-b')).toBe(
      'feat/nested'
    )
    expect(
      selectOrchestrationWorkerWorkspaceLabel(state, 'folder:shared-folder', 'runtime:env-b')
    ).toBe('Paired Nested Folder')
    // Paired nested SSH must NOT leak to local or bare SSH lookups.
    expect(selectOrchestrationWorkerWorkspaceLabel(state, worktreeId, 'local')).toBeNull()
    expect(selectOrchestrationWorkerWorkspaceLabel(state, worktreeId, 'ssh:nested')).toBeNull()
    expect(
      selectOrchestrationWorkerWorkspaceLabel(state, 'folder:shared-folder', 'local')
    ).toBeNull()
  })
})
