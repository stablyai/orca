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

type LaunchPreferences = { model: string | null; effort: string | null; serviceTier?: string }
type RetryFlags = { agent?: string; model?: string; effort?: string; serviceTier?: string }

const NOTHING_REQUESTED: LaunchPreferences = { model: null, effort: null }
const OPUS_MAX: LaunchPreferences = { model: 'opus', effort: 'max' }

function startChatWorker(
  requested: LaunchPreferences,
  effective: LaunchPreferences,
  followUpOf?: string,
  agent = 'claude'
) {
  const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Continue the work' })
  return db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    followUpOf,
    startOptions: {
      agent,
      launch: {
        requested: { agent, ...requested },
        effective: { agent, ...effective }
      }
    }
  }).dispatch
}

function startFollowUp(requested: LaunchPreferences, effective = OPUS_MAX) {
  return startChatWorker(requested, effective, startChatWorker(NOTHING_REQUESTED, effective).id)
}

function retryDefaults(prior: { id: string; task_id: string }, flags: RetryFlags = {}) {
  const parts = {
    orchestration: {
      resolveOrchestrationWorkerServer: () => Promise.reject(new Error('no paired server'))
    },
    workers: { resolveOrchestrationAgentLauncher: () => undefined }
  }
  return withRetryWorkerLaunchDefaults({ parts }, db, prior.task_id, {
    retryOf: prior.id,
    worktree: 'current',
    ...flags
  })
}

describe('withRetryWorkerLaunchDefaults', () => {
  it('keeps the requested Codex tier with its model and effort across retries', async () => {
    const requested = { model: 'gpt-5.2-codex', effort: 'high', serviceTier: 'priority' }
    const prior = startChatWorker(
      requested,
      { model: 'fallback', effort: 'medium', serviceTier: 'default' },
      undefined,
      'codex'
    )
    for (const flags of [{}, { agent: 'codex' }]) {
      expect(await retryDefaults(prior, flags)).toMatchObject({
        agent: 'codex',
        model: 'gpt-5.2-codex',
        effort: 'high',
        serviceTier: 'priority'
      })
    }
    expect((await retryDefaults(prior, { model: 'other' })).serviceTier).toBeUndefined()
  })

  it('inherits the effective model and effort of a follow-up that requested neither', async () => {
    expect(await retryDefaults(startFollowUp(NOTHING_REQUESTED))).toMatchObject({
      agent: 'claude',
      model: 'opus',
      effort: 'max',
      inheritedLaunchPreferences: true
    })
  })

  it('never pins the defaults a first Dispatch started with', async () => {
    const params = await retryDefaults(startChatWorker(NOTHING_REQUESTED, OPUS_MAX))
    expect(params.agent).toBe('claude')
    expect(params.model).toBeUndefined()
    expect(params.effort).toBeUndefined()
    expect(params.inheritedLaunchPreferences).toBeUndefined()
  })

  it('never adds an effective effort to a requested model', async () => {
    const params = await retryDefaults(startFollowUp({ model: 'sonnet', effort: null }))
    expect(params.model).toBe('sonnet')
    expect(params.effort).toBeUndefined()
  })

  it('never inherits an effective effort that has no model', async () => {
    const params = await retryDefaults(
      startFollowUp(NOTHING_REQUESTED, { model: null, effort: 'high' })
    )
    expect(params.effort).toBeUndefined()
    expect(params.inheritedLaunchPreferences).toBeUndefined()
  })

  it.each([{ model: 'sonnet' }, { agent: 'codex' }])(
    'inherits nothing from the effective launch when the retry passes %o',
    async (flags) => {
      const params = await retryDefaults(startFollowUp(NOTHING_REQUESTED), flags)
      expect(params.model).toBe(flags.model)
      expect(params.effort).toBeUndefined()
      expect(params.inheritedLaunchPreferences).toBeUndefined()
    }
  )
})
