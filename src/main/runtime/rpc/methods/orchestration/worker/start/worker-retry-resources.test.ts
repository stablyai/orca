import { expect, it } from 'vitest'
import { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { withRetryWorkerLaunchDefaults } from './worker-retry-launch-defaults'

const unpaired = () => Promise.reject(new Error('no paired server'))
const runtime = {
  parts: {
    orchestration: {
      resolveOrchestrationWorkerServer: unpaired,
      callOrchestrationWorkerServer: unpaired
    },
    workers: { resolveOrchestrationAgentLauncher: () => undefined }
  }
}

it('preserves the recorded skill and account when retrying a failed dispatch', async () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const run = db.runs.createRun({
      objective: 'resource retry',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    const start = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 2,
      taskSpec: 'review',
      taskRunId: run.id,
      startOptions: {
        agent: 'codex',
        resolvedWorktreeId: 'folder:review',
        skill: 'review-code',
        account: 'account-review'
      }
    })
    db.workerDispatches.failWorkerStart(
      start.dispatch.id,
      'agent_readiness',
      'failed before first turn'
    )
    const retry = await withRetryWorkerLaunchDefaults(runtime, db, start.task.id, {
      retryOf: start.dispatch.id
    })
    expect(retry).toEqual({
      retryOf: start.dispatch.id,
      worktree: 'id:folder:review',
      inheritedWorktree: true,
      agent: 'codex',
      skill: 'review-code',
      account: 'account-review'
    })
    expect(
      await withRetryWorkerLaunchDefaults(runtime, db, start.task.id, {
        retryOf: start.dispatch.id,
        terminal: 'term-existing'
      })
    ).toEqual({
      retryOf: start.dispatch.id,
      terminal: 'term-existing',
      skill: 'review-code',
      account: 'account-review'
    })
  } finally {
    db.close()
  }
})
