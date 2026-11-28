import { afterEach, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { withTestAgentSessionDatabase } from '../../../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import {
  hostTestOperationId,
  HOST_TEST_SESSION as SESSION
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  abortedBeforeWrite,
  openingReleaseRig,
  rejectedSend,
  type OpeningReleaseRig
} from './structured-agent-session-opening-release.test-fixture'

// A queued card's send S is refused on the attach child A for its permission mode, so the host
// starts B for S. Only the writer's committed, applied rejection of S (or of a later attempt of
// S's card that S left waiting) releases B's held warning, and it names B.
let f: OpeningReleaseRig

afterEach(async () => {
  await f.rig.dispose()
  vi.restoreAllMocks()
})

async function replacing(...texts: string[]) {
  f = await openingReleaseRig()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const queued = await f.queuedBehindWork(...(texts.length ? texts : ['next']))
  f.refuseAdmissionForPermission()
  return queued
}

/** The card's committed state, read from storage while the handover still awaits its write. */
function savedStateOf(card: string) {
  return withTestAgentSessionDatabase(f.rig.root, (db) => {
    const state = db
      .prepare('SELECT state FROM journal_queue_cards WHERE message_id=?')
      .get(card)?.state
    return typeof state === 'string' ? state : undefined
  })
}

const replacement = () => {
  const child = f.session().child
  return child?.generation === 'generation-2' ? child : undefined
}

it('a Stop refused after B is marked started leaves B ready; S’s committed rejection releases B', async () => {
  const {
    cards: [card],
    drain
  } = await replacing()
  vi.spyOn(f.journal(), 'acceptStop').mockRejectedValueOnce(new Error('disk full'))
  let stopped: ReturnType<typeof f.rig.stop> | undefined
  f.atReplacementReady(() => {
    stopped = f.rig.stop()
  })
  let open = (): void => {}
  const gate = new Promise<void>((resolve) => (open = resolve))
  const around = f.aroundRejection({ before: () => gate })
  await drain()
  await eventually(() => expect(around.seen()).toBeDefined())
  const S = around.seen()!.clientMessageId
  expect(await stopped).toMatchObject({ ok: false })
  const B = replacement()!
  expect(B).toMatchObject({ phase: 'ready', startedFor: S })
  // S was refused on A and never admitted on B; nothing is released while its write is held.
  expect(f.rig.dispatch).toHaveBeenCalledTimes(2)
  expect(f.released()).not.toHaveBeenCalled()
  open()
  await eventually(() => expect(f.released()).toHaveBeenCalled())
  expect(f.released().mock.calls).toEqual([[SESSION, B.fence, 'generation-2', S]])
  expect((await f.rig.submission(S))?.dispatchState).toBe('rejected')
  // Its card stays spent: S may have reached the agent.
  expect(await savedStateOf(card!)).toBe('dispatched')
})

it('a Stop that aborts B before it is marked started leaves no B to release', async () => {
  const { drain } = await replacing()
  vi.spyOn(f.journal(), 'acceptStop').mockRejectedValueOnce(new Error('disk full'))
  const resume = f.rig.holdNextStart()
  const around = f.aroundRejection({})
  await drain()
  await eventually(() => expect(f.rig.starts).toHaveBeenCalledTimes(2))
  expect(await f.stopWithFailedAcceptance()).toMatchObject({ ok: false })
  resume()
  await eventually(() => expect(around.seen()).toBeDefined())
  await eventually(async () =>
    expect((await f.rig.submission(around.seen()!.clientMessageId))?.dispatchState).toBe('rejected')
  )
  expect(replacement()?.phase).not.toBe('ready')
  expect(f.released()).not.toHaveBeenCalled()
})

it('an accepted Stop ends B, so S’s rejection releases nothing', async () => {
  const { drain } = await replacing()
  let stopped: ReturnType<typeof f.rig.stop> | undefined
  f.atReplacementReady(() => {
    stopped = f.rig.stop()
  })
  await drain()
  await eventually(() => expect(stopped).toBeDefined())
  expect(await stopped).toMatchObject({ ok: true })
  const S = f.dispatched(1)!
  await eventually(async () => expect((await f.rig.submission(S))?.dispatchState).toBe('rejected'))
  await eventually(() => expect(replacement()).toBeUndefined())
  expect(f.released()).not.toHaveBeenCalled()
})

it('S’s rejection that fails to save writes unknown and releases nothing', async () => {
  const { drain } = await replacing()
  vi.spyOn(f.journal(), 'acceptStop').mockRejectedValueOnce(new Error('disk full'))
  f.atReplacementReady(() => void f.rig.stop())
  const around = f.aroundRejection({
    before: async () => {
      throw new Error('disk full')
    }
  })
  await drain()
  await eventually(() => expect(around.seen()).toBeDefined())
  const S = around.seen()!.clientMessageId
  await eventually(async () => expect((await f.rig.submission(S))?.dispatchState).toBe('unknown'))
  expect(replacement()?.phase).toBe('ready')
  expect(f.released()).not.toHaveBeenCalled()
})

it('S’s rejection whose COMMIT fails releases nothing', async () => {
  const { drain } = await replacing()
  vi.spyOn(f.journal(), 'acceptStop').mockRejectedValueOnce(new Error('disk full'))
  f.atReplacementReady(() => void f.rig.stop())
  await withTestAgentSessionDatabase(f.rig.root, (db) =>
    db.exec(`CREATE TABLE f2_parent(id TEXT PRIMARY KEY);
      CREATE TABLE f2_child(parent TEXT REFERENCES f2_parent(id) DEFERRABLE INITIALLY DEFERRED);
      CREATE TRIGGER f2_fail_commit AFTER UPDATE OF payload_json ON journal_submission_attempts
      WHEN json_extract(NEW.payload_json, '$.dispatchState') = 'rejected'
      BEGIN INSERT INTO f2_child VALUES('missing'); END`)
  )
  const around = f.aroundRejection({})
  await drain()
  await eventually(() => expect(around.seen()).toBeDefined())
  await eventually(() =>
    expect(around.spy.mock.results.some((result) => result.type === 'return')).toBe(true)
  )
  await Promise.allSettled(around.spy.mock.results.map((result) => result.value))
  expect((await f.rig.submission(around.seen()!.clientMessageId))?.dispatchState).not.toBe(
    'rejected'
  )
  expect(f.released()).not.toHaveBeenCalled()
})

/** S's handover on B is aborted by a refused Stop before any write: its card waits again. */
function abortOnReplacement(after?: () => Promise<unknown>) {
  f.rig.dispatch.mockImplementationOnce(abortedBeforeWrite(() => f.stopWithFailedAcceptance()))
  return f.aroundRejection(after ? { after } : {})
}

it('a card left waiting by an unwritten S is still owed; its next attempt’s end releases S', async () => {
  const {
    cards: [card],
    drain
  } = await replacing()
  let waiting: { state: string | undefined; released: number } | undefined
  abortOnReplacement(async () => {
    waiting = { state: await savedStateOf(card!), released: f.released().mock.calls.length }
  })
  f.rig.dispatch.mockResolvedValueOnce(rejectedSend(agentSessionFailureFact('providerRejected')))
  await drain()
  await eventually(() => expect(f.released()).toHaveBeenCalled())
  expect(waiting).toEqual({ state: 'waiting', released: 0 })
  const [S1, S2] = [f.dispatched(1)!, f.dispatched(3)!]
  expect(S2).not.toBe(S1)
  expect((await f.rig.handoff(card!))?.clientMessageId).toBe(S2)
  const B = replacement()!
  expect(B.startedFor).toBe(S1)
  expect(f.released().mock.calls).toEqual([[SESSION, B.fence, 'generation-2', S1]])
})

it('through a chain of waiting attempts, the card’s ending attempt releases the first', async () => {
  const { drain } = await replacing()
  abortOnReplacement()
  f.rig.dispatch
    .mockImplementationOnce(abortedBeforeWrite(() => f.stopWithFailedAcceptance()))
    .mockResolvedValueOnce(rejectedSend(agentSessionFailureFact('providerRejected')))
  await drain()
  await eventually(() => expect(f.released()).toHaveBeenCalled())
  const [S1, S2, S3] = [f.dispatched(1)!, f.dispatched(3)!, f.dispatched(4)!]
  expect(new Set([S1, S2, S3]).size).toBe(3)
  expect(f.released().mock.calls).toEqual([[SESSION, replacement()!.fence, 'generation-2', S1]])
})

it('Send Now of the waiting card ends it under its own operation id and releases S', async () => {
  const {
    cards: [card],
    drain
  } = await replacing()
  abortOnReplacement(async () => f.holdNextAutomatic(card!))
  f.rig.dispatch.mockResolvedValueOnce(rejectedSend(agentSessionFailureFact('providerRejected')))
  await drain()
  await eventually(() => expect(f.automaticParked()).toBe(true))
  const sendNow = hostTestOperationId()
  expect(await f.rig.sendNow(card!, sendNow)).toMatchObject({ ok: true })
  await eventually(() => expect(f.released()).toHaveBeenCalled())
  expect(f.dispatched(3)).toBe(sendNow)
  expect(f.released().mock.calls).toEqual([
    [SESSION, replacement()!.fence, 'generation-2', f.dispatched(1)]
  ])
})

it('another card’s attempt on the same child never releases S', async () => {
  const {
    cards: [first, other],
    drain
  } = await replacing('next', 'other')
  abortOnReplacement(async () => f.holdNextAutomatic(first!))
  await drain()
  await eventually(() => expect(f.automaticParked()).toBe(true))
  // Send Now may hand its submission over at once: only it can reach the provider next.
  f.rig.dispatch.mockResolvedValueOnce(rejectedSend(agentSessionFailureFact('providerRejected')))
  const sent = await f.rig.sendNow(other!)
  if (!sent.ok || !('submission' in sent.value)) {
    throw new Error(`expected Send Now to hand the card over, got ${JSON.stringify(sent)}`)
  }
  const S2 = sent.value.clientMessageId
  expect(sent.value.submission.queuedMessageId).toBe(other)
  // The held card paused the queue: remove it, then resume, so Send Now's submission runs alone.
  expect(await f.rig.deleteQueued(first!)).toMatchObject({ ok: true })
  expect(await f.rig.resume()).toMatchObject({ ok: true })
  try {
    await eventually(async () =>
      expect((await f.journal().reads.submission(S2))?.dispatchState).toBe('rejected')
    )
  } catch {
    const results = await Promise.all(
      f.rig.dispatch.mock.results.map(async (r) => {
        try {
          return await r.value
        } catch (error) {
          return String(error)
        }
      })
    )
    expect({
      calls: f.rig.dispatch.mock.calls.map((call) => call[0].clientMessageId),
      results,
      S2,
      sent,
      parks: f.automaticParked()
    }).toEqual({})
  }
  expect(f.dispatched(3)).toBe(S2)
  expect(replacement()?.startedFor).toBe(f.dispatched(1))
  expect(f.released()).not.toHaveBeenCalled()
})

it('a later attempt of a card whose opening attempt did not wait proves nothing', async () => {
  const {
    cards: [card],
    drain
  } = await replacing()
  // S1's rejection on B returns its card and commits, but its reply is lost: no release.
  const journal = f.journal()
  const write = journal.write.bind(journal)
  let lost = false
  vi.spyOn(journal, 'write').mockImplementation(async (operation, prepare) => {
    const commit = await write(operation, prepare)
    if (!lost && operation.kind === 'dispatch' && operation.input.state === 'rejected') {
      lost = true
      throw new Error('the reply was lost')
    }
    return commit
  })
  const refused = rejectedSend(agentSessionFailureFact('providerRejected'))
  f.rig.dispatch.mockResolvedValueOnce(refused).mockResolvedValueOnce(refused)
  await drain()
  await eventually(async () => expect(await savedStateOf(card!)).toBe('returned'))
  const S1 = f.dispatched(2)!
  expect((await journal.reads.submission(S1))?.dispatchState).toBe('rejected')
  const sent = await f.rig.sendNow(card!)
  if (!sent.ok || !('submission' in sent.value)) {
    throw new Error(`expected Send Now to hand the card over, got ${JSON.stringify(sent)}`)
  }
  const S2 = sent.value.clientMessageId
  await f.rig.resume()
  await eventually(async () =>
    expect((await journal.reads.submission(S2))?.dispatchState).toBe('rejected')
  )
  expect(f.dispatched(3)).toBe(S2)
  expect(replacement()?.startedFor).toBe(S1)
  expect(f.released()).not.toHaveBeenCalled()
})
