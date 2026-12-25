// Why: --to dispatch: (no id) must fail closed like run:, not reroute to the sender's own Dispatch.
import { afterEach, expect, it, vi } from 'vitest'
import { createWorkerReleaseFixture } from '../worker/release/worker-release.test-fixture'

afterEach(() => vi.restoreAllMocks())

it('refuses a blank dispatch: address from a Dispatch-bound worker without storing mail', async () => {
  const { db, call, activeRunId, startWorker } = createWorkerReleaseFixture()
  try {
    const { dispatchId } = await startWorker()
    const inbox = `run:${activeRunId}`
    const count = () => db.db.prepare('SELECT COUNT(*) AS n FROM messages').get()
    const before = db.getAllMessagesForHandle(inbox)
    const total = count()
    const payloads = [undefined, JSON.stringify({ dispatchId })]
    for (const to of ['dispatch:', 'dispatch:   ']) {
      for (const payload of payloads) {
        await expect(
          call('orchestration.send', { from: 'term_worker', to, subject: 'hi', body: 'x', payload })
        ).rejects.toMatchObject({
          code: 'dispatch_not_found',
          message: expect.stringContaining('needs a Dispatch ID')
        })
        expect(db.getAllMessagesForHandle(to)).toEqual([])
      }
    }
    expect(db.getAllMessagesForHandle(inbox)).toEqual(before)
    expect(count()).toEqual(total)
  } finally {
    db.close()
  }
})
