import { afterEach, expect, it, vi } from 'vitest'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  eventually,
  rigMessage
} from './structured-agent-session-queued-message-rig-provider.test-fixture'

let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

const diskFull = () =>
  Promise.reject(
    Object.assign(new Error('database or disk is full'), { code: 'ERR_SQLITE_ERROR', errcode: 13 })
  )

async function failureNotices(current: QueuedMessageTestRig) {
  const history = await current.host.history({ sessionId: SESSION, direction: 'tail' })
  if (!history.ok) {
    throw new Error('history refused')
  }
  return history.page.items.flatMap(({ body }) =>
    body.kind === 'status' && body.failure ? [body.failure] : []
  )
}

// The disk that stops the agent also refuses the row explaining the stop, so the cause has to
// outlive the process that saw it.
it('still names the full disk when the stop could only be recorded after a restart', async () => {
  rig = await createQueuedMessageTestRig()
  const sent = await rig.workingSend()
  await rig.settleAccepted(sent, 'cut')
  await rig
    .journal()
    .appendItem(
      { provider: 'codex', threadId: THREAD, turnId: 'turn-cut', ordinal: 1 },
      { kind: 'turn', turnId: 'turn-cut', state: 'running', startedAt: 1 },
      { fence: 1, turnScope: { kind: 'thread' } }
    )

  const journal = rig.journal()
  vi.spyOn(journal, 'appendSteps').mockImplementation(diskFull)
  vi.spyOn(journal, 'settleDeadGeneration').mockImplementation(diskFull)
  vi.spyOn(journal, 'settleStaleState').mockImplementation(diskFull)
  rig
    .providerEvents()
    .appendItem(
      { provider: 'codex', threadId: THREAD, turnId: 'turn-cut', ordinal: 2 },
      rigMessage('reply'),
      { turnScope: { kind: 'thread' } }
    )
  await eventually(() => expect(rig!.store.getRecord(SESSION)?.lease.claimStatus).toBe('released'))

  expect(await failureNotices(rig)).toEqual([])

  await rig.crashRestartHostFromDisk()
  expect(await failureNotices(rig)).toEqual([{ kind: 'hostDiskFull' }])
})
