import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { withRetryWorkerLaunchDefaults } from './worker-retry-launch-defaults'

let db: OrchestrationDb
beforeEach(() => {
  db = new OrchestrationDb(':memory:')
})
afterEach(() => {
  db.close()
})

function retryDefaults(
  requested: { model: string | null; effort: string | null },
  flags: { agent?: string; model?: string; effort?: string } = {}
) {
  const task = db.createTask({ runId: 'run_legacy_local', spec: 'Continue the work' })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: {
      agent: 'claude',
      launch: {
        requested: { agent: 'claude', ...requested },
        effective: { agent: 'claude', model: 'opus', effort: 'max' }
      }
    }
  })
  return withRetryWorkerLaunchDefaults({}, db, task.id, {
    retryOf: dispatch.id,
    worktree: 'current',
    ...flags
  })
}

describe('withRetryWorkerLaunchDefaults', () => {
  it('inherits the effective model and effort of a chat follow-up that requested neither', async () => {
    expect(await retryDefaults({ model: null, effort: null })).toMatchObject({
      agent: 'claude',
      model: 'opus',
      effort: 'max',
      inheritedLaunchPreferences: true
    })
  })

  it('never adds an effective effort to a requested model', async () => {
    const params = await retryDefaults({ model: 'sonnet', effort: null })
    expect(params.model).toBe('sonnet')
    expect(params.effort).toBeUndefined()
  })

  it.each([{ model: 'sonnet' }, { agent: 'codex' }])(
    'inherits nothing from the effective launch when the retry passes %o',
    async (flags) => {
      const params = await retryDefaults({ model: null, effort: null }, flags)
      expect(params.model).toBe(flags.model)
      expect(params.effort).toBeUndefined()
      expect(params.inheritedLaunchPreferences).toBeUndefined()
    }
  )
})
