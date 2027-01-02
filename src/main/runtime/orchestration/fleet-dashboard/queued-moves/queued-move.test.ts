import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import { OrchestrationError } from '../../orchestration-error'
import { listQueuedMoves } from '../../db/fleet/queued-move-store'
import { writeWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { listFleetEvents } from '../../db/fleet/fleet-event-store'
import { cancelQueuedMove, moveOrQueue } from './queued-move-queue'
import { tryQueuedMove } from './queued-move-runner'

let db: OrchestrationDb
afterEach(() => db.close())

function setup() {
  db = new OrchestrationDb(':memory:')
  const run = db.runs.createRun({
    objective: 'work',
    coordinatorHandle: 'coord',
    coordinatorPaneKey: 'tab:11111111-1111-4111-8111-111111111111'
  })
  const task = db.tasks.createTask({ runId: run.id, spec: 'move me' })
  const dispatch = db.dispatches.createDispatchContext({
    taskId: task.id,
    assigneeHandle: 'term_worker',
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  const runtime = {
    parts: {
      host: {
        requireStore: () => ({ getSettings: () => ({ experimentalFleetDashboard: true }) })
      },
      mail: { notifyMessageArrived: () => {} },
      orchestration: {
        getOrchestrationDb: () => db,
        listOrchestrationWorkerServers: async () => [],
        callOrchestrationWorkerServer: async () => ({}),
        resolveOrchestrationWorkerServer: async (): Promise<never> => {
          throw new Error('only here is used')
        }
      }
    },
    showRepo: async () => {
      throw new Error('no repo')
    }
  }
  const presence = (value: 'working' | 'resting') =>
    writeWorkerPresence(db, dispatch.id, {
      presence: value,
      generation: value === 'working' ? 1 : 2,
      fence: null,
      report: null,
      reportedGeneration: null,
      reportedMailCount: null
    })
  return { run, dispatch, runtime, presence }
}

const busy = () =>
  Promise.reject(new OrchestrationError('worker_busy', 'in a turn', { effectsApplied: false }))

describe('a move asked for during a turn', () => {
  it('is queued, waits out the turn, then runs once at rest and is cleared', async () => {
    const { dispatch, runtime, presence } = setup()
    const startRunner = vi.fn()
    // Replayed as the Run's coordinator, never as the unverified caller that asked.
    const move = { dispatch: dispatch.id, to: 'here', from: 'term_someone_else' }

    const receipt = await moveOrQueue(runtime, move, {
      run: busy,
      authorize: () => {},
      startRunner
    })

    expect(receipt).toMatchObject({ queued: true, dispatchId: dispatch.id, replaced: false })
    expect(startRunner).toHaveBeenCalledOnce()
    const [queued] = listQueuedMoves(db)
    expect(queued).toMatchObject({ dispatchId: dispatch.id, to: 'here', requestedBy: 'coord' })

    const runMove = vi.fn(async () => ({ moved: true }))
    presence('working')
    expect(await tryQueuedMove(runtime, queued, { move: runMove })).toBe('waiting')
    expect(runMove).not.toHaveBeenCalled()

    presence('resting')
    expect(await tryQueuedMove(runtime, queued, { move: runMove })).toBe('moved')
    expect(runMove).toHaveBeenCalledOnce()
    expect(listQueuedMoves(db)).toEqual([])
  })

  it('needs an authorized caller, is replaced by a newer ask and dropped by cancel', async () => {
    const { dispatch, runtime } = setup()
    const move = { dispatch: dispatch.id, to: 'here', from: 'coord' }
    const refuse = () => {
      throw new OrchestrationError('consumer_fenced', 'not this Run')
    }
    await expect(
      moveOrQueue(runtime, move, { run: busy, authorize: refuse, startRunner: () => {} })
    ).rejects.toThrow('not this Run')
    expect(listQueuedMoves(db)).toEqual([])

    await moveOrQueue(runtime, move, { run: busy, authorize: () => {}, startRunner: () => {} })
    const again = await moveOrQueue(runtime, move, {
      run: busy,
      authorize: () => {},
      startRunner: () => {}
    })

    expect(again).toMatchObject({ queued: true, replaced: true })
    expect(listQueuedMoves(db)).toHaveLength(1)
    expect(cancelQueuedMove(runtime, dispatch.id)).toMatchObject({ cancelled: true })
    expect(listQueuedMoves(db)).toEqual([])
    expect(() => cancelQueuedMove(runtime, dispatch.id)).toThrow(/no queued move/)
  })

  it('is dropped with the reason when it cannot run at rest, and never asked again', async () => {
    const { run, dispatch, runtime, presence } = setup()
    await moveOrQueue(
      runtime,
      { dispatch: dispatch.id, to: 'here', from: 'coord' },
      { run: busy, authorize: () => {}, startRunner: () => {} }
    )
    presence('resting')
    const refused = vi.fn(() =>
      Promise.reject(new OrchestrationError('placement_refused', 'no room on the target.'))
    )

    expect(await tryQueuedMove(runtime, listQueuedMoves(db)[0], { move: refused })).toBe('failed')
    expect(listQueuedMoves(db)).toEqual([])
    expect(listFleetEvents(db, { limit: 5 })[0]).toMatchObject({
      kind: 'worker_move_failed',
      dispatchId: dispatch.id,
      reason: 'no room on the target.'
    })
    expect(db.inbox.getUnreadMessages(`run:${run.id}`, ['status'])).toHaveLength(1)
  })

  it('cannot be cancelled or replaced once it runs, and waits again when the turn had not ended', async () => {
    const { dispatch, runtime, presence } = setup()
    const ask = { dispatch: dispatch.id, to: 'here', from: 'coord' }
    const steps = { run: busy, authorize: () => {}, startRunner: () => {} }
    await moveOrQueue(runtime, ask, steps)
    presence('resting')
    let finish = (): void => {}
    const pending = new Promise<void>((resolve) => {
      finish = resolve
    })

    const running = tryQueuedMove(runtime, listQueuedMoves(db)[0], { move: () => pending })

    expect(listQueuedMoves(db)[0].startedAt).not.toBeNull()
    expect(() => cancelQueuedMove(runtime, dispatch.id)).toThrow(/already moving/)
    await expect(moveOrQueue(runtime, ask, steps)).rejects.toThrow(/already moving/)
    finish()
    expect(await running).toBe('moved')
    expect(listQueuedMoves(db)).toEqual([])

    await moveOrQueue(runtime, ask, steps)
    expect(await tryQueuedMove(runtime, listQueuedMoves(db)[0], { move: busy })).toBe('waiting')
    expect(listQueuedMoves(db)[0].startedAt).toBeNull()
    expect(cancelQueuedMove(runtime, dispatch.id)).toMatchObject({ cancelled: true })
  })
})
