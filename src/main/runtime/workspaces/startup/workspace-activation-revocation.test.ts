import { expect, it } from 'vitest'
import { pluginRuntimeRpc } from '../../../plugins/runtime/plugin-runtime-rpc'
import { pluginHostCallRevoked } from '../../../plugins/workers/host-api/plugin-host-call-scope'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { WORKTREE_ACTIVATE_METHOD } from '../../rpc/methods/workspaces/worktree-activate-method'

const REPO = { id: 'repo', path: '/repo', displayName: 'repo', badgeColor: 'blue', addedAt: 1 }
const WORKTREE = { id: 'repo::/scan', repoId: REPO.id }

function pendingActivation() {
  const resolving = Promise.withResolvers<void>()
  const resolved = Promise.withResolvers<typeof WORKTREE>()
  const wakes: string[] = []
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({
      getRepos: () => [REPO],
      getRepo: (repoId) => (repoId === REPO.id ? REPO : undefined)
    })
  )
  Object.assign(runtime, {
    resolveGitWorktreeSelector: () => {
      resolving.resolve()
      return resolved.promise
    },
    wakeWorkspaceVm: async (worktreeId: string) => wakes.push(worktreeId),
    getExistingOrchestrationDb: () => null
  })
  runtime.attachWindow(7)
  runtime.markGraphReady(7)
  return { runtime, resolving: resolving.promise, resolve: () => resolved.resolve(WORKTREE), wakes }
}

it('refuses a plugin activation whose approval was revoked during workspace resolution', async () => {
  const fixture = pendingActivation()
  let approved = true
  const rpc = pluginRuntimeRpc(fixture.runtime, [WORKTREE_ACTIVATE_METHOD])
  const activation = rpc(
    'worktree.activate',
    { worktree: 'id:repo::/scan' },
    {
      plugin: { key: 'workspace-opener', name: 'Workspace opener' },
      beforeEffect() {
        if (!approved) {
          throw pluginHostCallRevoked()
        }
      }
    }
  )
  await fixture.resolving
  approved = false
  fixture.resolve()
  await expect(activation).rejects.toMatchObject({ code: 'consent_required' })
  expect(fixture.wakes).toEqual([])
})

it('refuses an activation cancelled during workspace resolution before waking the workspace', async () => {
  const fixture = pendingActivation()
  const controller = new AbortController()
  const activation = fixture.runtime.activateManagedWorktree('id:repo::/scan', {
    reader: undefined,
    signal: controller.signal
  })
  await fixture.resolving
  controller.abort(new Error('workspace open cancelled'))
  fixture.resolve()
  await expect(activation).rejects.toThrow('workspace open cancelled')
  expect(fixture.wakes).toEqual([])
})
