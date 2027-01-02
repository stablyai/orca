import { expect, it } from 'vitest'
import {
  recordHostRepoSelector,
  recordHostTaskRepo
} from '../../../../../orchestration/db/hosts/host-repo-store'
import { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { resolveMoveRepo } from './worker-move-target-check'

it('uses the saved project name when recovering a worker from a deleted host', async () => {
  const db = new OrchestrationDb(':memory:')
  try {
    recordHostTaskRepo(db, {
      taskId: 'task-1',
      environmentId: 'deleted-pod',
      hostRepo: 'id:source-only-repo',
      callerWorktree: null
    })
    recordHostRepoSelector(db, 'deleted-pod', 'id:source-only-repo', 'name:orca')
    const unavailable = async (): Promise<never> => {
      throw new Error('Host unavailable')
    }
    await expect(
      resolveMoveRepo(
        {
          showRepo: unavailable,
          parts: {
            orchestration: {
              getOrchestrationDb: () => db,
              callOrchestrationWorkerServer: unavailable
            }
          }
        },
        { taskId: 'task-1', environmentId: 'deleted-pod', conversationId: null },
        null,
        false
      )
    ).resolves.toBe('name:orca')
  } finally {
    db.close()
  }
})
