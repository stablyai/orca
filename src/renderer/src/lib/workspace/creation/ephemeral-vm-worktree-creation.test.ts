import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { prepareRequestForCreate } from './ephemeral-vm-worktree-creation'
import { makeVisiblePendingWorktreeCreation } from './pending-worktree-creation.test-fixture'

const approval = vi.hoisted(() => ({ skipReason: '' }))
vi.mock('@/runtime/repo-hooks/ensure-hooks-confirmed', () => ({
  ensureHooksApproved: async () => ({ decision: 'skip', skipReason: approval.skipReason })
}))

afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it.each(['declined', 'inspection-failed'])(
  'keeps the typed task when approving a changed VM recipe ends as %s',
  async (skipReason) => {
    approval.skipReason = skipReason
    const pending = makeVisiblePendingWorktreeCreation('creation-1')
    const request = {
      ...pending.request,
      quickPrompt: 'Add a dark theme',
      ephemeralVmRecipe: {
        recipeId: 'vm',
        sourceRepoId: 'repo',
        projectId: 'github:acme/app',
        approvedRecipeHash: 'before-the-edit'
      }
    }
    useAppStore.setState({
      pendingWorktreeCreations: { 'creation-1': { ...pending, request } }
    })
    vi.stubGlobal('window', {
      ...globalThis.window,
      api: {
        ephemeralVm: {
          provision: async () => ({
            ok: false,
            error: 'Recipe vm changed in orca.yaml and needs approval before running.',
            errorCode: 'recipeTrustMismatch',
            stderr: ''
          })
        }
      }
    })

    expect(await prepareRequestForCreate('creation-1', request)).toBeNull()

    expect(useAppStore.getState().pendingWorktreeCreations['creation-1']).toMatchObject({
      status: 'error',
      error: 'Recipe vm changed in orca.yaml and needs approval before running.',
      request: { quickPrompt: 'Add a dark theme' }
    })
  }
)
