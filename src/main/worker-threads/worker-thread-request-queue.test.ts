import { describe, expect, it } from 'vitest'
import { inProcessWorker } from './in-process-worker.test-fixture'
import { WorkerThreadRequestQueue } from './worker-thread-request-queue'

type Request = { id: number; name: string }
type Response = { id: number; name: string }

describe('WorkerThreadRequestQueue abortWhileQueuedOnly', () => {
  it('withdraws only the queued call; the running one finishes on the same worker', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    const { factory, controls } = inProcessWorker<Request>(async (request) => {
      if (request.name === 'running') {
        await gate
      }
      return { id: request.id, name: request.name }
    })
    const queue = new WorkerThreadRequestQueue<Request, Response>({
      factory,
      idleTeardownMs: 60_000,
      maxConsecutiveDeaths: 3,
      createUnavailableError: (message) => new Error(message),
      describeTimeout: (ms) => `timeout ${ms}`,
      describeExit: (code) => `exit ${code}`,
      describeCrashLoop: (last) => `crash loop ${last}`,
      onUnavailable: () => {}
    })
    const deadline = new AbortController()
    const running = queue.dispatch(
      (id) => ({ id, name: 'running' }),
      10_000,
      deadline.signal,
      undefined,
      true
    )
    const queued = queue.dispatch(
      (id) => ({ id, name: 'queued' }),
      10_000,
      deadline.signal,
      undefined,
      true
    )
    const queuedOutcome = queued.then(
      () => 'resolved',
      () => 'rejected'
    )

    deadline.abort(new Error('deadline'))
    expect(await queuedOutcome).toBe('rejected')
    release()
    await expect(running).resolves.toMatchObject({ name: 'running' })

    const after = await queue.dispatch((id) => ({ id, name: 'after' }), 10_000)
    expect(after.name).toBe('after')
    expect(controls.spawned).toBe(1)
    queue.dispose()
  })
})
