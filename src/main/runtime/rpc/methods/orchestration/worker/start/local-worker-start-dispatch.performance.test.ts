import { afterEach, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../../../../orca-runtime'
import { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import {
  lifecycleWorkspaceKey,
  markWorkspaceWorkerRemoval,
  withRevalidatedWorkerScope
} from '../../../../../workspaces/lifecycle/workspace-worker-lifecycle'
import { mockWorkerWorkspaceStore } from '../../../../../workspaces/lifecycle/worker-workspace-store.test-fixture'
import { admitTestWorker } from './workspace-worker-admission.test-fixture'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

// #54943: worker admission reuses workspace routing and must not repeat catalog or launch resolution.
it.each(['local', 'ssh:fixture'] as const)(
  'does no catalog or launch resolution at N and 10N admissions with a %s removal in progress',
  async (hostId) => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const db = new OrchestrationDb(':memory:')
    const runtime = new OrcaRuntimeService()
    mockWorkerWorkspaceStore(runtime)
    const parentId = 'repo::/parent'
    const otherId = 'repo::/other'
    const parentKey = lifecycleWorkspaceKey(parentId, hostId)
    const removalEntered = Promise.withResolvers<void>()
    const releaseRemoval = Promise.withResolvers<void>()
    const pending: Promise<unknown>[] = []
    let unmark: (() => void) | undefined
    try {
      runtime.setOrchestrationDb(db)
      const removal = withRevalidatedWorkerScope(
        runtime,
        () => [parentKey],
        async () => {
          unmark = markWorkspaceWorkerRemoval(runtime, parentKey)
          removalEntered.resolve()
          await releaseRemoval.promise
        },
        parentKey
      )
      pending.push(removal.catch(() => undefined))
      await Promise.race([removalEntered.promise, removal])
      const show = vi.spyOn(runtime, 'showManagedWorktree')
      const launch = vi.spyOn(runtime, 'showManagedTerminalWorkspace')
      const target = vi.spyOn(runtime, 'resolveTerminalWorkspaceLaunchTarget')
      const read = vi.spyOn(runtime, 'readLiveWorkerWorktrees')
      const refused = expect(
        admitTestWorker(runtime, db, {
          spec: 'Fenced child',
          worktree: 'new-child',
          creationTarget: { repoSelector: 'repo', parentWorktreeId: parentId, parentHostId: hostId }
        })
      ).rejects.toThrow('This workspace is being removed')
      pending.push(refused.catch(() => undefined))

      for (const count of [2, 20]) {
        await Promise.all(
          Array.from({ length: count }, (_, index) => {
            const spec = `Unrelated ${count}-${index}`
            if (index % 3 === 0) {
              return admitTestWorker(runtime, db, {
                spec,
                worktree: `id:${otherId}`,
                resolvedWorktree: { id: otherId, hostId }
              })
            }
            if (index % 3 === 1) {
              return admitTestWorker(runtime, db, {
                spec,
                worktree: 'new-top-level',
                creationTarget: { repoSelector: 'repo' }
              })
            }
            return admitTestWorker(runtime, db, {
              spec,
              worktree: 'new-child',
              creationTarget: {
                repoSelector: 'repo',
                parentWorktreeId: otherId,
                parentHostId: hostId
              }
            })
          })
        )
        expect(show).not.toHaveBeenCalled()
        expect(launch).not.toHaveBeenCalled()
        expect(target).not.toHaveBeenCalled()
        expect(read).not.toHaveBeenCalled()
      }
      releaseRemoval.resolve()
      await refused
      expect(show).not.toHaveBeenCalled()
    } finally {
      releaseRemoval.resolve()
      await Promise.allSettled(pending)
      unmark?.()
      runtime.stopOrchestrationFederationRelay()
      db.close()
    }
  }
)
