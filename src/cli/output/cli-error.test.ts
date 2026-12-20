import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatCliError } from './cli-error'
import { RuntimeRpcFailureError } from '../runtime/connection/types'
import { WORKTREE_SELECTOR_GIT_NOT_FOUND_CAUSE } from '../../shared/worktree/catalog/worktree-scan-failure'
import { withWorktreeSelectorRecovery } from '../workspaces/worktree-selector-recovery'

describe('missing-Git worktree selector refusal', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const missingGitFailure = () =>
    new RuntimeRpcFailureError({
      id: 'req',
      ok: false,
      error: {
        code: 'selector_not_found',
        message:
          'Orca cannot find Git on PATH to scan "DemoApp" (/repos/demo-app). Install Git or add the existing Git executable\'s directory to PATH, then restart Orca.',
        data: {
          cause: WORKTREE_SELECTOR_GIT_NOT_FOUND_CAUSE,
          repoId: 'repo-1',
          repoPath: '/repos/demo-app'
        }
      },
      _meta: { runtimeId: 'rt' }
    })

  it('prints the missing-Git guidance without generic selector-form hints', () => {
    const formatted = formatCliError(missingGitFailure(), {
      worktreeSelector: 'path:/repos/demo-app'
    })
    expect(formatted).toContain('Orca cannot find Git on PATH')
    expect(formatted).not.toContain('Valid selector forms')
    expect(formatted).not.toContain('No Orca workspace matched')
  })

  it('does not attach generic selector recovery in withWorktreeSelectorRecovery', async () => {
    const original = missingGitFailure()
    const error = await withWorktreeSelectorRecovery(
      Promise.reject(original),
      ['Generic recovery'],
      'path:/repos/demo-app'
    ).catch((caught: unknown) => caught)
    expect(error).toBe(original)
    expect(error).toBeInstanceOf(RuntimeRpcFailureError)
    if (error instanceof RuntimeRpcFailureError) {
      expect(error.data).toEqual({
        cause: WORKTREE_SELECTOR_GIT_NOT_FOUND_CAUSE,
        repoId: 'repo-1',
        repoPath: '/repos/demo-app'
      })
    }
  })
})
