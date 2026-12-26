import { describe, expect, it } from 'vitest'
import { WORKTREE_SELECTOR_GIT_NOT_FOUND_CAUSE } from '../../../../../../../shared/worktree/catalog/worktree-scan-failure'
import { mapRuntimeError } from '../../../../responses/rpc-response'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { WorkspaceSelectorGitNotFoundError } from '../../../../../workspaces/catalog/missing-git-selector-error'
import { resolveWorkerWorktreeCreationTarget } from './placement/worker-worktree-creation'
import {
  refuseUnmatchedWorkerSelector,
  translateRemoteRetryWorkspaceError
} from './worker-start-selector-refusal'

const missingGit = () =>
  Promise.reject(
    new WorkspaceSelectorGitNotFoundError({
      id: 'repo-1',
      path: '/repos/demo-app',
      displayName: 'DemoApp'
    })
  )

describe('refuseUnmatchedWorkerSelector', () => {
  it('preserves Git guidance and pre-acceptance receipt data for missing-Git failures', async () => {
    const label = { flag: '--worktree', value: 'path:/repos/demo-app' } as const
    const error = await refuseUnmatchedWorkerSelector(label, missingGit).catch((e: unknown) => e)
    const reply = mapRuntimeError('req', { runtimeId: 'rt' }, error)
    expect(error).toBeInstanceOf(OrchestrationError)
    expect(reply.error).toEqual({
      code: 'selector_not_found',
      message:
        'Orca cannot find Git on PATH to scan "DemoApp" (/repos/demo-app). Install Git or add the existing Git executable\'s directory to PATH, then restart Orca. Nothing was started; no effects were applied.',
      data: {
        cause: WORKTREE_SELECTOR_GIT_NOT_FOUND_CAUSE,
        repoId: 'repo-1',
        repoPath: '/repos/demo-app',
        effectsApplied: false,
        flag: '--worktree',
        value: 'path:/repos/demo-app'
      }
    })
  })

  it('preserves retry target and Git guidance without claiming the workspace is gone', async () => {
    const label = {
      flag: '--worktree',
      value: 'id:repo-1::/repos/demo-app',
      retryOf: 'ctx_prev'
    } as const
    const error = await refuseUnmatchedWorkerSelector(label, missingGit).catch((e: unknown) => e)
    const reply = mapRuntimeError('req', { runtimeId: 'rt' }, error)
    expect(reply.error).toEqual({
      code: 'selector_not_found',
      message:
        'Orca cannot find Git on PATH to scan "DemoApp" (/repos/demo-app). Install Git or add the existing Git executable\'s directory to PATH, then restart Orca. Cannot resolve Dispatch ctx_prev\'s workspace (id:repo-1::/repos/demo-app). Nothing was started; no effects were applied.',
      data: {
        cause: WORKTREE_SELECTOR_GIT_NOT_FOUND_CAUSE,
        repoId: 'repo-1',
        repoPath: '/repos/demo-app',
        effectsApplied: false,
        flag: '--worktree',
        value: 'id:repo-1::/repos/demo-app',
        retryOf: 'ctx_prev'
      }
    })
  })

  it('keeps missing-Git errors out of worker_workspace_gone during remote retry translation', () => {
    const remoteError = new OrchestrationError(
      'selector_not_found',
      'Orca cannot find Git on PATH to scan "DemoApp" (/repos/demo-app). Install Git or add the existing Git executable\'s directory to PATH, then restart Orca. Nothing was started; no effects were applied.',
      {
        cause: WORKTREE_SELECTOR_GIT_NOT_FOUND_CAUSE,
        repoId: 'repo-1',
        repoPath: '/repos/demo-app',
        effectsApplied: false,
        flag: '--worktree',
        value: 'id:repo-1::/repos/demo-app'
      }
    )

    const preEffects = translateRemoteRetryWorkspaceError(remoteError, {
      inheritedWorktree: true,
      retryOf: 'ctx_prev',
      worktree: 'id:repo-1::/repos/demo-app'
    })
    expect(preEffects).toBeInstanceOf(OrchestrationError)
    expect(preEffects).toMatchObject({
      code: 'selector_not_found',
      message:
        'Orca cannot find Git on PATH to scan "DemoApp" (/repos/demo-app). Install Git or add the existing Git executable\'s directory to PATH, then restart Orca. Cannot resolve Dispatch ctx_prev\'s workspace (id:repo-1::/repos/demo-app). Nothing was started; no effects were applied.',
      data: {
        cause: WORKTREE_SELECTOR_GIT_NOT_FOUND_CAUSE,
        repoId: 'repo-1',
        repoPath: '/repos/demo-app',
        effectsApplied: false,
        flag: '--worktree',
        value: 'id:repo-1::/repos/demo-app',
        retryOf: 'ctx_prev'
      }
    })

    const postEffects = translateRemoteRetryWorkspaceError(remoteError, {
      inheritedWorktree: true,
      retryOf: 'ctx_prev',
      worktree: 'id:repo-1::/repos/demo-app',
      effectsApplied: true
    })
    expect(postEffects).toBeInstanceOf(OrchestrationError)
    expect(postEffects).toMatchObject({
      code: 'selector_not_found',
      message:
        'Orca cannot find Git on PATH to scan "DemoApp" (/repos/demo-app). Install Git or add the existing Git executable\'s directory to PATH, then restart Orca. Cannot resolve Dispatch ctx_prev\'s workspace (id:repo-1::/repos/demo-app).',
      data: {
        cause: WORKTREE_SELECTOR_GIT_NOT_FOUND_CAUSE,
        repoId: 'repo-1',
        repoPath: '/repos/demo-app',
        effectsApplied: true,
        flag: '--worktree',
        value: 'id:repo-1::/repos/demo-app',
        retryOf: 'ctx_prev'
      }
    })
  })
  it('does not blame an explicit --repo when new-child parent lookup fails with missing Git', async () => {
    const parentMissingGit = new WorkspaceSelectorGitNotFoundError({
      id: 'parent-repo',
      path: '/repos/parent-app',
      displayName: 'ParentApp'
    })
    const error = await refuseUnmatchedWorkerSelector({ flag: '--repo', value: 'dest-repo' }, () =>
      resolveWorkerWorktreeCreationTarget({
        runtime: {
          showManagedWorktree: async () => {
            throw parentMissingGit
          }
        },
        requestedWorktree: 'new-child',
        repo: 'dest-repo',
        callerWorktreeId: 'parent-repo::/repos/parent-app'
      })
    ).catch((e: unknown) => e)
    const reply = mapRuntimeError('req', { runtimeId: 'rt' }, error)
    expect(error).toBeInstanceOf(OrchestrationError)
    expect(reply.error).toEqual({
      code: 'selector_not_found',
      message:
        'Orca cannot find Git on PATH to scan "ParentApp" (/repos/parent-app). Install Git or add the existing Git executable\'s directory to PATH, then restart Orca. Cannot resolve the dispatching terminal\'s workspace for --worktree new-child. Nothing was started; no effects were applied.',
      data: {
        cause: WORKTREE_SELECTOR_GIT_NOT_FOUND_CAUSE,
        repoId: 'parent-repo',
        repoPath: '/repos/parent-app',
        effectsApplied: false
      }
    })
  })
})
