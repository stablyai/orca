import { describe, expect, it } from 'vitest'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import {
  registerServerPortForwardStateAccessor,
  workspaceRunsOnServer
} from './server-port-forward-support'

describe('workspaceRunsOnServer with twin rows', () => {
  it('resolves a host-less worktree twin to the asking server only when that server publishes it directly', () => {
    const repoId = 'repo-1'
    const worktreeId = `${repoId}::/work/app`
    const state: WorktreeRuntimeOwnerState = {
      settings: null,
      runtimeEnvironments: [{ id: 'env-1' }, { id: 'env-2' }],
      repos: [
        { id: repoId, executionHostId: 'local' },
        { id: repoId, executionHostId: 'runtime:env-1' }
      ],
      worktreesByRepo: {
        [repoId]: [
          { id: worktreeId, repoId, hostId: 'local' },
          {
            id: worktreeId,
            repoId,
            hostId: 'runtime:env-1',
            runtimeOwnerEnvironmentId: 'env-1'
          }
        ]
      },
      activeWorktreeId: worktreeId,
      activeWorkspaceExecutionHostId: 'local'
    }
    registerServerPortForwardStateAccessor(() => state)
    expect(workspaceRunsOnServer('env-1', worktreeId, 'runtime:env-1')).toBe(true)
    expect(workspaceRunsOnServer('env-1', worktreeId)).toBe(true)
    expect(workspaceRunsOnServer('env-1', worktreeId, 'local')).toBe(false)
    expect(workspaceRunsOnServer('env-2', worktreeId)).toBe(false)
    expect(workspaceRunsOnServer('env-1', `${repoId}::/not-on-either`)).toBe(false)
  })

  it('keeps refusing nested SSH copies and an active SSH selection for host-less checks', () => {
    const repoId = 'repo-1'
    const worktreeId = `${repoId}::/work/app`
    const nestedState: WorktreeRuntimeOwnerState = {
      settings: null,
      runtimeEnvironments: [{ id: 'env-1' }],
      repos: [
        { id: repoId, executionHostId: 'local' },
        { id: repoId, executionHostId: 'runtime:env-1' },
        { id: repoId, executionHostId: 'runtime:env-1', connectionId: 'box' }
      ],
      worktreesByRepo: {
        [repoId]: [
          { id: worktreeId, repoId, hostId: 'local' },
          {
            id: worktreeId,
            repoId,
            hostId: 'runtime:env-1',
            runtimeOwnerEnvironmentId: 'env-1'
          },
          {
            id: worktreeId,
            repoId,
            hostId: 'ssh:box',
            runtimeOwnerEnvironmentId: 'env-1'
          }
        ]
      },
      detectedWorktreesByRepo: {
        [repoId]: {
          worktrees: [
            {
              id: worktreeId,
              repoId,
              hostId: 'runtime:env-1',
              runtimeOwnerEnvironmentId: 'env-1'
            }
          ]
        }
      },
      activeWorktreeId: null,
      activeWorkspaceExecutionHostId: null
    }
    registerServerPortForwardStateAccessor(() => nestedState)
    expect(workspaceRunsOnServer('env-1', worktreeId)).toBe(false)

    const activeSshState: WorktreeRuntimeOwnerState = {
      settings: null,
      runtimeEnvironments: [{ id: 'env-1' }],
      repos: [
        { id: repoId, executionHostId: 'runtime:env-1' },
        { id: repoId, executionHostId: 'ssh:box' }
      ],
      worktreesByRepo: {
        [repoId]: [
          {
            id: worktreeId,
            repoId,
            hostId: 'runtime:env-1',
            runtimeOwnerEnvironmentId: 'env-1'
          },
          { id: worktreeId, repoId, hostId: 'ssh:box' }
        ]
      },
      activeWorktreeId: worktreeId,
      activeWorkspaceExecutionHostId: 'ssh:box'
    }
    registerServerPortForwardStateAccessor(() => activeSshState)
    expect(workspaceRunsOnServer('env-1', worktreeId)).toBe(false)
    expect(workspaceRunsOnServer('env-1', worktreeId, 'runtime:env-1')).toBe(true)
  })

  it('resolves detected worktree twins and folder workspace twins while refusing nested SSH folders', () => {
    const repoId = 'repo-1'
    const worktreeId = `${repoId}::/work/app`
    const state: WorktreeRuntimeOwnerState = {
      settings: null,
      runtimeEnvironments: [{ id: 'wsl:Ubuntu' }, { id: 'env-1' }, { id: 'env-2' }],
      repos: [
        { id: repoId, executionHostId: 'local' },
        { id: repoId, executionHostId: 'runtime:wsl%3AUbuntu' }
      ],
      worktreesByRepo: {
        [repoId]: [{ id: worktreeId, repoId, hostId: 'local' }]
      },
      detectedWorktreesByRepo: {
        [repoId]: {
          worktrees: [
            {
              id: worktreeId,
              repoId,
              hostId: 'runtime:wsl:Ubuntu',
              runtimeOwnerEnvironmentId: 'wsl:Ubuntu'
            }
          ]
        }
      },
      folderWorkspaces: [
        {
          id: 'notes',
          projectGroupId: 'pg-local',
          folderPath: '/work/notes',
          executionHostId: 'local'
        },
        {
          id: 'notes',
          projectGroupId: 'pg-env1',
          folderPath: '/work/notes',
          executionHostId: 'runtime:env-1'
        },
        {
          id: 'ssh-dir',
          projectGroupId: 'pg-local',
          folderPath: '/work/ssh',
          executionHostId: 'local'
        },
        {
          id: 'ssh-dir',
          projectGroupId: 'pg-env1',
          folderPath: '/work/ssh',
          executionHostId: 'runtime:env-1',
          connectionId: 'box'
        }
      ],
      projectGroups: [
        { id: 'pg-local', executionHostId: 'local' },
        { id: 'pg-env1', executionHostId: 'runtime:env-1' }
      ],
      activeWorktreeId: null,
      activeWorkspaceExecutionHostId: null
    }
    registerServerPortForwardStateAccessor(() => state)
    expect(workspaceRunsOnServer('wsl:Ubuntu', worktreeId)).toBe(true)
    expect(workspaceRunsOnServer('env-1', 'folder:notes')).toBe(true)
    expect(workspaceRunsOnServer('env-2', 'folder:notes')).toBe(false)
    expect(workspaceRunsOnServer('env-1', 'folder:ssh-dir')).toBe(false)
  })
})
