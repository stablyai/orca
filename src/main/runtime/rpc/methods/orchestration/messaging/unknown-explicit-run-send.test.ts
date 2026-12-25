// Why: an unknown --run must fail closed instead of routing into the sender's own current Run.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'

describe('orchestration.send with an unknown --run', () => {
  const harness = createOrchestrationRpcHarness()

  afterEach(() => harness.cleanup())

  it('refuses without storing mail in the sender current Run', async () => {
    const { db, runtime, ctx, activeRunId } = harness.setup()
    vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})

    await expect(
      harness.call(
        'orchestration.send',
        { from: 'term_coord', run: 'run_does_not_exist', subject: 'handover', body: 'test' },
        ctx
      )
    ).rejects.toMatchObject({
      code: 'run_not_found',
      message: expect.stringContaining('run_does_not_exist')
    })
    const row: unknown = db.db
      .prepare(`SELECT COUNT(*) AS n FROM messages WHERE to_handle = ?`)
      .get(`run:${activeRunId}`)
    expect(row).toEqual({ n: 0 })
  })
})
