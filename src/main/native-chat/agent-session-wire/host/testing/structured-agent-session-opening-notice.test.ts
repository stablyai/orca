import { afterEach, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentJournalItemKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentSessionMessagePayload } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { structuredAgentSessionCommandTurn } from '../../../../../shared/agent-session/view/structured-agent-session-command-turn-identity'
import { withTestAgentSessionDatabase } from '../../../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import {
  hostTestMessage,
  hostTestOperationId,
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import { QUEUED_RIG_CALLER } from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  openingReleaseRig,
  rejectedSend,
  type OpeningReleaseRig
} from './structured-agent-session-opening-release.test-fixture'

// The host tells the exact child started for a send that the send ended unsent only from the
// writer's applied rejection of that send, after it committed; a card waiting again is still owed.
let f: OpeningReleaseRig

afterEach(async () => {
  await f.rig.dispose()
  vi.restoreAllMocks()
})

/** The attach child exits, so the next send starts a child of its own for that send. */
async function sendStartedRig() {
  f = await openingReleaseRig()
  await f.rig.workingSend()
  const { fence, generation } = f.session().child!
  await f.rig.host.handleAdapterEvent({
    type: 'ended',
    sessionId: SESSION,
    cause: 'unexpected-exit',
    reason: 'the attached agent exited',
    fence,
    acquisitionGeneration: generation!,
    observedAt: HOST_TEST_NOW
  })
  await eventually(() => expect(f.session().child).toBeNull())
}

function sendCompact() {
  const body = { ...hostTestMessage('/compact'), command: { name: 'compact' } }
  const id = hostTestOperationId()
  const fields = { body: agentSessionMessagePayload(body) }
  const envelope = f.rig.envelope(fields, 'agentSession.send', id)
  return {
    id,
    result: f.rig.host.send(QUEUED_RIG_CALLER, { envelope, ...fields, body, userSend: true })
  }
}

async function settledSend(sent = f.rig.send('first')) {
  await sent.result
  await eventually(async () =>
    expect((await f.rig.submission(sent.id))?.dispatchState).toBe('rejected')
  )
  return sent.id
}

/** Exactly one release, naming the child started for `id` and `id`, after `settle` was called. */
function expectReleased(id: string, settle?: { mock: { invocationCallOrder: number[] } }) {
  const child = f.session().child!
  expect(child.startedFor).toBe(id)
  expect(f.released().mock.calls).toEqual([[SESSION, child.fence, child.generation, id]])
  if (settle) {
    expect(settle.mock.invocationCallOrder[0]).toBeLessThan(
      f.released().mock.invocationCallOrder[0]!
    )
  }
}

it('opens a send-started child with that send as its origin and releases nothing on admission', async () => {
  await sendStartedRig()
  const open = vi.spyOn(f.rig.host.collaboratorsForTests().deps.adapter, 'open')
  const id = await f.rig.workingSend()
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ startedFor: id }))
  expect(f.released()).not.toHaveBeenCalled()
})

it('releases nothing for a child that was not started for a send', async () => {
  f = await openingReleaseRig()
  f.rig.dispatch.mockResolvedValueOnce(rejectedSend(agentSessionFailureFact('providerRejected')))
  await settledSend()
  expect(f.session().child?.startedFor).toBeUndefined()
  expect(f.released()).not.toHaveBeenCalled()
})

it.each([
  { case: 'provider refusal', outcome: rejectedSend(agentSessionFailureFact('providerRejected')) },
  {
    case: 'withdrawal before the write',
    outcome: rejectedSend(agentSessionFailureFact('cancelled', { neverReachedAgent: true }))
  }
])('releases after a direct send’s $case commits', async ({ outcome }) => {
  await sendStartedRig()
  f.rig.dispatch.mockResolvedValueOnce(outcome)
  const resolve = vi.spyOn(f.journal(), 'resolveDispatch')
  expectReleased(await settledSend(), resolve)
})

it('releases after a body the host cannot hand over is refused', async () => {
  await sendStartedRig()
  const { reads } = f.journal()
  const read = reads.itemBody.bind(reads)
  let unreadable = ''
  vi.spyOn(reads, 'itemBody').mockImplementation(async (key) =>
    key === agentJournalSubmissionKey(unreadable) ? null : read(key)
  )
  const sent = f.rig.send('first message')
  unreadable = sent.id
  const id = await settledSend(sent)
  expect(f.rig.dispatch).toHaveBeenCalledTimes(1)
  expectReleased(id)
})

it('releases a refused opening compact command after its settlement', async () => {
  await sendStartedRig()
  f.rig.compact.mockResolvedValueOnce(rejectedSend(agentSessionFailureFact('commandRefused')))
  expectReleased(await settledSend(sendCompact()))
})

it('releases nothing when a refused compact’s result turn fails to save, though its dispatch is saved', async () => {
  await sendStartedRig()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const compact = sendCompact()
  const result = agentJournalItemKey(structuredAgentSessionCommandTurn(compact.id).resultIdentity)
  f.rig.compact.mockImplementationOnce(async () => {
    await withTestAgentSessionDatabase(f.rig.root, (db) =>
      db.exec(`CREATE TRIGGER f2_reject_result BEFORE INSERT ON journal_items
        WHEN NEW.item_id='${result}' BEGIN SELECT RAISE(ABORT, 'turn unavailable'); END`)
    )
    return rejectedSend(agentSessionFailureFact('commandRefused'))
  })
  const settle = vi.spyOn(f.journal(), 'settleCommand')
  await compact.result
  await eventually(() => expect(settle).toHaveBeenCalled())
  await expect(settle.mock.results[0]!.value).rejects.toThrow('turn unavailable')
  await eventually(async () =>
    expect((await f.rig.submission(compact.id))?.dispatchState).toBe('rejected')
  )
  expect(f.session().child?.startedFor).toBe(compact.id)
  expect(f.released()).not.toHaveBeenCalled()
})

it('releases the exact send whose preparation failed, once its failure commits, and only once', async () => {
  await sendStartedRig()
  vi.spyOn(f.journal(), 'prepareHandover').mockRejectedValueOnce(new Error('disk full'))
  const settle = vi.spyOn(f.journal(), 'settleStartFailure')
  const id = await settledSend()
  expectReleased(id, settle)
  // The same start key again is already settled: the writer applies nothing, so no proof.
  const [again] = settle.mock.calls[0]!
  expect(await f.journal().settleStartFailure(again)).toBeNull()
  expect(f.released()).toHaveBeenCalledTimes(1)
})

it('releases nothing when saving that preparation failure fails', async () => {
  await sendStartedRig()
  vi.spyOn(f.journal(), 'prepareHandover').mockRejectedValueOnce(new Error('disk full'))
  const settle = vi
    .spyOn(f.journal(), 'settleStartFailure')
    .mockRejectedValueOnce(new Error('still full'))
  f.rig.send('first message')
  await eventually(() => expect(settle).toHaveBeenCalled())
  await expect(settle.mock.results[0]!.value).rejects.toThrow('still full')
  expect(f.released()).not.toHaveBeenCalled()
})

it('an already settled send’s repeated rejection returns a cursor but no proof', async () => {
  await sendStartedRig()
  f.rig.dispatch.mockResolvedValueOnce(rejectedSend(agentSessionFailureFact('providerRejected')))
  const id = await settledSend()
  const applied = vi.fn()
  const cursor = await f.journal().resolveDispatch(
    {
      clientMessageId: id,
      fence: f.session().child!.fence,
      ...rejectedSend(agentSessionFailureFact('providerRejected')),
      openingSend: id
    },
    undefined,
    applied
  )
  expect(cursor).not.toBeNull()
  expect(applied).not.toHaveBeenCalled()
  expect(f.released()).toHaveBeenCalledTimes(1)
})

it('a committed rejection whose reply is lost releases nothing, and its retry proves nothing', async () => {
  await sendStartedRig()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const journal = f.journal()
  const write = journal.write.bind(journal)
  let lost: Parameters<typeof journal.resolveDispatch>[0] | undefined
  vi.spyOn(journal, 'write').mockImplementation(async (operation, prepare) => {
    const commit = await write(operation, prepare)
    if (!lost && operation.kind === 'dispatch' && operation.input.state === 'rejected') {
      lost = operation.input
      throw new Error('the reply was lost')
    }
    return commit
  })
  f.rig.dispatch.mockResolvedValueOnce(rejectedSend(agentSessionFailureFact('providerRejected')))
  const id = await settledSend()
  expect(lost?.clientMessageId).toBe(id)
  const applied = vi.fn()
  await journal.resolveDispatch(lost!, undefined, applied)
  expect(applied).not.toHaveBeenCalled()
  expect(f.released()).not.toHaveBeenCalled()
})
