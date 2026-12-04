import { afterEach, expect, it, vi } from 'vitest'
import { makeRepo } from '../../../../../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import { readLiveWorkerWorktrees } from '../../../../../../orchestration/db/worker-dispatch/live-workers-by-worktree'
import { createWorkerWorktree } from './worker-worktree-creation'

afterEach(() => {
  vi.useRealTimers()
})

// #54943: publishing a checkout for the removal guard must not trigger another orchestration refresh.
it('makes the checkout visible synchronously without publishing a second stage change', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const db = new OrchestrationDb(':memory:')
  const runtime = new OrcaRuntimeService(null)
  runtime.setOrchestrationDb(db)
  let notices = 0
  const unsubscribe = runtime.onClientEvent((event) => {
    if (event.type === 'agentOrchestrationChanged') {
      notices++
    }
  })
  try {
    const repo = makeRepo({ id: 'repo' })
    const task = db.createTask({ runId: 'run_legacy_local', spec: 'Create a worktree' })
    const { dispatch } = db.createStartingWorkerDispatch({
      taskId: task.id,
      startOptions: { worktree: 'new-top-level' },
      creator: { kind: 'system' },
      maxDepth: 1
    })
    await Promise.resolve()
    notices = 0
    const worktreeId = 'repo::/published'
    const stopProvisioning = new Error('Fixture stops provisioning after publication')
    vi.spyOn(runtime, 'showRepo').mockResolvedValue(repo)
    vi.spyOn(runtime, 'createManagedWorktree').mockImplementationOnce(async (args) => {
      await Promise.resolve()
      expect(notices).toBe(1)
      args.onWorkspaceCreated?.(worktreeId)
      expect(readLiveWorkerWorktrees(db)).toEqual([{ worktreeId, hostId: null }])
      await Promise.resolve()
      expect(notices).toBe(1)
      throw stopProvisioning
    })
    await expect(
      createWorkerWorktree({
        runtime,
        db,
        dispatchId: dispatch.id,
        requestedWorktree: 'new-top-level',
        target: { repoSelector: repo.id },
        params: { from: 'term_coordinator', name: 'published', setup: 'skip' },
        agent: 'codex',
        withAgentTerminal: false,
        effects: []
      })
    ).rejects.toBe(stopProvisioning)
  } finally {
    unsubscribe()
    db.close()
  }
})
