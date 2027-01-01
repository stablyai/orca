import { expect, it, onTestFinished, vi } from 'vitest'
import { countIo, expectIoAtScale } from '#shared/testing/operation-count.test-support'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  makeAutomationRun,
  setupLimitEvents,
  setupSlotWaits,
  slotSkipped
} from '../observation/limited-chat-run.test-fixture'

// #98893: Repeated schedule slots and incoming events must not reopen the same chat for every run.
it('bounds chat reads for schedule slots and event folding', async () => {
  onTestFinished(() => void vi.useRealTimers())
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  const t = await setupSlotWaits()
  const io = countIo()
  io.spy('rpc', t.host, 'journalReads', 'conversation')
  const run = makeAutomationRun({ chatSessionId: SESSION })
  const readers = t.host.deps.journalDatabase.readers
  const database = readers.database.bind(readers)
  let busy = false
  const index = vi.spyOn(readers, 'database').mockImplementation(
    io.wrap('sql', async (request) => {
      if (busy) {
        throw new Error('busy')
      }
      return database(request)
    })
  )
  try {
    await expectIoAtScale(
      (size) =>
        Array.from({ length: size }, (_, i) =>
          makeAutomationRun({ ...run, id: `prior-${i}`, status: 'completed' })
        ),
      async (done) => expect(await slotSkipped(done, 'chat')).toBe(false),
      { n: 2, ceiling: { rpc: 0, sql: 0, fs: 0 }, io }
    )
    busy = true
    await expectIoAtScale(
      (size) =>
        Array.from({ length: size }, (_, i) => makeAutomationRun({ ...run, id: `prior-${i}` })),
      async (open) => expect(await slotSkipped(open)).toBe(false),
      { n: 2, ceiling: { rpc: 2, sql: 1, fs: 0 }, io }
    )
    busy = false
    await t.limitTurn(t.id, 'a', NOW + 500)
    await expectIoAtScale(
      (size) => {
        const { offer, runs } = setupLimitEvents()
        for (let i = 1; i < size; i++) {
          runs.push({ ...runs[0]!, id: `prior-${i}` })
        }
        return offer
      },
      async (offer) => expect(await offer('next')).toMatchObject({ status: 'pending' }),
      { n: 2, ceiling: { rpc: 2, sql: 0, fs: 0 }, io }
    )
  } finally {
    index.mockRestore()
    io.restore()
    setStructuredAgentSessionHost(null)
    await t.rig.dispose()
  }
})
