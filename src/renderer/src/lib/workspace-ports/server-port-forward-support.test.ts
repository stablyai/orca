import { describe, expect, it } from 'vitest'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import {
  registerServerPortForwardStateAccessor,
  workspaceRunsOnServer
} from './server-port-forward-support'

describe('workspaceRunsOnServer with twin rows', () => {
  it('decides by the named host, and by the asking server when none is named', () => {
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
      activeWorktreeId: null,
      activeWorkspaceExecutionHostId: null
    }
    registerServerPortForwardStateAccessor(() => state)
    expect(workspaceRunsOnServer('env-1', worktreeId, 'runtime:env-1')).toBe(true)
    // A caller with no host still asks the server it would forward through, not this app's twin row.
    expect(workspaceRunsOnServer('env-1', worktreeId)).toBe(true)
    // An id the asked server does not publish keeps today's answer.
    expect(workspaceRunsOnServer('env-2', worktreeId)).toBe(false)
    expect(workspaceRunsOnServer('env-1', `${repoId}::/not-on-either`)).toBe(false)
  })
})
