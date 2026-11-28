import { afterEach, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionMessagePayload } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  hostTestMessage,
  hostTestOperationId,
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

// The host tells the exact child its opening send ended unsent only after that send's durable
// settlement, and only when the settlement ends it; a queued card that waits again is still owed.
let rig: QueuedMessageTestRig

afterEach(async () => {
  await rig.dispose()
  vi.restoreAllMocks()
})

const hostSession = () => rig.host.collaboratorsForTests().sessions.get(SESSION)!
const released = () =>
  vi.mocked(rig.host.collaboratorsForTests().deps.adapter.releaseOpeningNotice!)
const rejected = (fact: Parameters<typeof agentSessionFailureWords>[0]) => ({
  state: 'rejected' as const,
  ...agentSessionFailureWords(fact, { surface: 'rejection' })
})

function sendCompact() {
  const body = { ...hostTestMessage('/compact'), command: { name: 'compact' } }
  const id = hostTestOperationId()
  const fields = { body: agentSessionMessagePayload(body) }
  const envelope = rig.envelope(fields, 'agentSession.send', id)
  return {
    id,
    result: rig.host.send(QUEUED_RIG_CALLER, { envelope, ...fields, body, userSend: true })
  }
}

async function settledSend(sent: { id: string; result: Promise<unknown> } = rig.send('first')) {
  const { id, result } = sent
  await result
  await eventually(async () => expect((await rig.submission(id))?.dispatchState).toBe('rejected'))
  return id
}

function expectReleasedAfterSettlement(
  id: string,
  settle: { mock: { invocationCallOrder: number[] } }
) {
  const { child } = hostSession()
  expect(released().mock.calls).toEqual([[SESSION, child!.fence, 'generation-1', id]])
  expect(settle.mock.invocationCallOrder.at(-1)).toBeLessThan(
    released().mock.invocationCallOrder[0]!
  )
}

it('opens a send-started child with that send as its origin and releases nothing on admission', async () => {
  rig = await createQueuedMessageTestRig({ restartable: true })
  await rig.workingSend()
  const { fence, generation } = hostSession().child!
  await rig.host.handleAdapterEvent({
    type: 'ended',
    sessionId: SESSION,
    cause: 'unexpected-exit',
    reason: 'the attached agent exited',
    fence,
    acquisitionGeneration: generation!,
    observedAt: HOST_TEST_NOW
  })
  await eventually(() => expect(hostSession().child).toBeNull())
  const open = vi.spyOn(rig.host.collaboratorsForTests().deps.adapter, 'open')
  const id = await rig.workingSend()
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ startedFor: id }))
  expect(released()).not.toHaveBeenCalled()
})

it.each([
  { case: 'provider refusal', outcome: rejected(agentSessionFailureFact('providerRejected')) },
  {
    case: 'withdrawal before the write',
    outcome: rejected(agentSessionFailureFact('cancelled', { neverReachedAgent: true }))
  }
])('releases after a direct send’s $case is settled', async ({ outcome }) => {
  rig = await createQueuedMessageTestRig()
  rig.dispatch.mockResolvedValueOnce(outcome)
  const resolve = vi.spyOn(hostSession().journal, 'resolveDispatch')
  const id = await settledSend()
  expectReleasedAfterSettlement(id, resolve)
})

it('releases after a body the host cannot hand over is refused', async () => {
  rig = await createQueuedMessageTestRig()
  const { journal } = hostSession()
  const read = journal.reads.itemBody.bind(journal.reads)
  let unreadable = ''
  vi.spyOn(journal.reads, 'itemBody').mockImplementation(async (key) =>
    key === agentJournalSubmissionKey(unreadable) ? null : read(key)
  )
  const resolve = vi.spyOn(journal, 'resolveDispatch')
  const { id, result } = rig.send('first message')
  unreadable = id
  await result
  await eventually(async () => expect((await rig.submission(id))?.dispatchState).toBe('rejected'))
  expect(rig.dispatch).not.toHaveBeenCalled()
  expectReleasedAfterSettlement(id, resolve)
})

it('releases a refused opening compact command after its settlement', async () => {
  rig = await createQueuedMessageTestRig()
  rig.compact.mockResolvedValueOnce(rejected(agentSessionFailureFact('commandRefused')))
  const id = await settledSend(sendCompact())
  const { child } = hostSession()
  expect(released().mock.calls).toEqual([[SESSION, child!.fence, 'generation-1', id]])
})

it('releases the exact send whose preparation failed, once its failure is saved', async () => {
  rig = await createQueuedMessageTestRig()
  const { journal } = hostSession()
  vi.spyOn(journal, 'prepareHandover').mockRejectedValueOnce(new Error('disk full'))
  const settle = vi.spyOn(journal, 'settleStartFailure')
  const id = await settledSend()
  expectReleasedAfterSettlement(id, settle)
})

it('releases nothing when saving that preparation failure fails', async () => {
  rig = await createQueuedMessageTestRig()
  const { journal } = hostSession()
  vi.spyOn(journal, 'prepareHandover').mockRejectedValueOnce(new Error('disk full'))
  const settle = vi
    .spyOn(journal, 'settleStartFailure')
    .mockRejectedValueOnce(new Error('still full'))
  rig.send('first message')
  await eventually(() => expect(settle).toHaveBeenCalled())
  // A release runs only after this save resolves, so its rejection settles the case.
  await expect(settle.mock.results[0]!.value).rejects.toThrow('still full')
  expect(released()).not.toHaveBeenCalled()
})

it('keeps a queued card withdrawn before its write owed: it waits again, then runs', async () => {
  rig = await createQueuedMessageTestRig({ starting: true })
  rig.dispatch
    .mockResolvedValueOnce(rejected(agentSessionFailureFact('providerRejected')))
    .mockResolvedValueOnce(
      rejected(agentSessionFailureFact('cancelled', { neverReachedAgent: true }))
    )
  const first = rig.send('first')
  await first.result
  const queued = await rig.send('next', 'queue-if-active').result
  if (!queued.ok || !('queued' in queued.value)) {
    throw new Error('Expected the message to queue behind the starting agent')
  }
  const card = queued.value.queued.messageId
  await rig.proveStart()
  // The card is handed over again after its unwritten refusal: it never ended, so only the
  // refused first send is released.
  await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(3))
  await eventually(async () => expect((await rig.handoff(card))?.dispatchState).toBe('pending'))
  expect(released().mock.calls.map((call) => call[3])).toEqual([first.id])
})
