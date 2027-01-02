import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { expect, it, vi } from 'vitest'
import { readTestJournalSnapshot } from '../../agent-session-journal/chat-reads/journal-observation.test-support'
import {
  busy,
  setup,
  startCodexTurn,
  rig,
  ask,
  enqueue
} from './structured-agent-session-manual-account-move.test-fixture'
import {
  HOST_TEST_SESSION as id,
  HOST_TEST_THREAD as threadId,
  HOST_TEST_NOW as now,
  hostTestOperationId
} from './testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from './testing/structured-agent-session-queued-message-rig-provider.test-fixture'

async function interrupt(queued = false) {
  const before = await (await busy(false))()
  if (queued) {
    await enqueue('after reply')
  }
  await ask('question', before.turn!.itemId)
  rig.closeSession.mockImplementationOnce(async (_, observe) => {
    observe?.({ root: 'exited', workload: 'exited' })
    return true
  })
  const result = await rig.host.stopForMove(id, hostTestOperationId())
  expect(result).toMatchObject({
    agent: 'gone',
    commands: 'ended',
    cut: { work: { kind: 'turn', id: 'work' } }
  })
  if (result.agent !== 'gone' || !result.cut) {
    throw new Error('missing cut')
  }
  return result.cut
}

async function finishReply() {
  await rig.journal().appendItem(
    { provider: 'codex', threadId, turnId: 'work', ordinal: 0 },
    {
      kind: 'turn',
      turnId: 'work',
      startedAt: now,
      state: 'completed',
      outcome: 'success',
      completedAt: now + 1
    },
    {
      fence: rig.store.requireWritableRecord(id).lease.runtimeFence,
      turnScope: AGENT_JOURNAL_THREAD_SCOPE
    }
  )
}

const pressStop = () =>
  rig.host.mutations.cancel(
    { callerKey: 'client-1' },
    {
      envelope: {
        ...rig.envelope({}, 'agentSession.cancel', hostTestOperationId()),
        expectedRuntimeFence: rig.store.getRecord(id)!.lease.runtimeFence
      }
    }
  )

it('admits one continuation when two move completions race on the same cut', async () => {
  const cut = await interrupt()
  const resume = () => rig.host.continueAfterMove(id, cut, 'here')
  const outcomes = Promise.all([resume(), resume()])
  await eventually(async () =>
    expect((await rig.journal().reads.submission(cut.clientMessageId))?.handedOverAt).toBeDefined()
  )
  await rig.settleAccepted(cut.clientMessageId, 'continued')
  expect((await outcomes).some((r) => r.outcome === 'continued')).toBe(true)
  await rig.crashRestartHostFromDisk()
  await rig.host.conversation(id)
  await resume()
  expect((await rig.journal().reads.input({ kind: 'input-count' })).count).toBe(2)
  expect((await rig.journal().reads.submission(cut.clientMessageId))?.dispatchState).toBe(
    'accepted'
  )
})

it('lets a newer message supersede a move before it can send', async () => {
  const cut = await interrupt()
  const message = await rig.workingSend()
  await rig.settleAccepted(message, 'new')
  expect((await rig.host.continueAfterMove(id, cut, 'there')).outcome).toBe('superseded')
  expect(await rig.journal().reads.submission(cut.clientMessageId)).toBeUndefined()
})

it('keeps interrupted work stopped after a Stop, also when the app restarts', async () => {
  const cut = await interrupt()
  await pressStop()
  expect((await rig.host.continueAfterMove(id, cut, 'here')).outcome).toBe('superseded')
  await rig.crashRestartHostFromDisk()
  expect((await rig.host.continueAfterMove(id, cut, 'here')).outcome).toBe('superseded')
  expect(await rig.journal().reads.submission(cut.clientMessageId)).toBeUndefined()
})

it('sends a continuation again, once, when the app died before the agent got it', async () => {
  const cut = await interrupt()
  const startsBefore = rig.starts.mock.calls.length
  rig.holdNextStart()
  void rig.host.continueAfterMove(id, cut, 'here').catch(() => {})
  await eventually(async () =>
    expect(await rig.journal().reads.submission(cut.clientMessageId)).toBeDefined()
  )
  await eventually(() => expect(rig.starts.mock.calls.length).toBe(startsBefore + 1))
  await rig.crashRestartHostFromDisk()
  const again = rig.host.continueAfterMove(id, cut, 'here')
  let second = ''
  await eventually(async () => {
    const sent = (await rig.journal().reads.generation()).submissions.find(
      (send) => send.clientMessageId !== cut.clientMessageId && send.origin === 'host'
    )
    expect(sent?.handedOverAt).toBeDefined()
    second = sent!.clientMessageId
  })
  await rig.settleAccepted(second, 'continued')
  expect((await again).outcome).toBe('continued')
  const { count } = await rig.journal().reads.input({ kind: 'input-count' })
  expect((await rig.host.continueAfterMove(id, cut, 'here')).outcome).toBe('continued')
  expect((await rig.journal().reads.input({ kind: 'input-count' })).count).toBe(count)
})

it('stays stopped when the person stops the continuation while its agent starts', async () => {
  const cut = await interrupt()
  const release = rig.holdNextStart()
  const first = rig.host.continueAfterMove(id, cut, 'here')
  await eventually(async () =>
    expect(await rig.journal().reads.submission(cut.clientMessageId)).toBeDefined()
  )
  await pressStop()
  release()
  expect((await first).outcome).toBe('refused')
  expect((await rig.host.continueAfterMove(id, cut, 'here')).outcome).toBe('refused')
})

it.each([false, true])(
  'after a restart, an old Stop is not the person stopping this work (stopped since: %s)',
  async (stoppedSince) => {
    await setup()
    await rig.settleAccepted(await rig.workingSend(), 'first')
    await pressStop()
    await rig.settleAccepted(await rig.workingSend(), 'second')
    rig.closeSession.mockImplementationOnce(async (_, observe) => {
      observe?.({ root: 'exited', workload: 'exited' })
      return true
    })
    const moveId = hostTestOperationId()
    const first = await rig.host.stopForMove(id, moveId)
    expect(first).toMatchObject({ agent: 'gone', commands: 'ended' })
    expect(first).not.toHaveProperty('stopped')
    if (stoppedSince) {
      await pressStop()
      await eventually(async () =>
        expect(await rig.host.stopForMove(id, moveId)).toHaveProperty('stopped')
      )
    }
    await rig.crashRestartHostFromDisk()
    const again = await rig.host.stopForMove(id, moveId)
    expect('stopped' in again).toBe(stoppedSince)
  }
)

it('answers a second press as the first: same cut, commands still unproven', async () => {
  await busy(false)
  rig.closeSession.mockImplementationOnce(async (_, observe) => {
    observe?.({ root: 'exited', workload: 'live' })
    return true
  })
  const moveId = hostTestOperationId()
  const first = await rig.host.stopForMove(id, moveId)
  expect(first).toMatchObject({ commands: 'unproven', cut: { work: { id: 'work' } } })
  expect(await rig.host.stopForMove(id, moveId)).toEqual(first)
})

it('runs a waiting message when nothing is left to continue', async () => {
  await busy(false)
  await enqueue('after reply')
  rig.closeSession.mockImplementationOnce(async (_, observe) => {
    await finishReply()
    observe?.({ root: 'exited', workload: 'exited' })
    return true
  })
  expect(await rig.host.stopForMove(id, hostTestOperationId())).toMatchObject({ cut: null })
  const [draft] = await rig.drafts()
  expect(await rig.handoff(draft.messageId)).toBeUndefined()
  await rig.host.continueAfterMove(id, null, 'here')
  await eventually(async () =>
    expect((await rig.handoff(draft.messageId))?.handedOverAt).toBeDefined()
  )
})

it('retains a queued send while the interrupted reply is resumed', async () => {
  const cut = await interrupt(true)
  const [draft] = await rig.drafts()
  expect(draft.state).toBe('waiting')
  expect(await rig.queuePause()).toEqual({ reason: 'restarted' })
  const pending = rig.host.continueAfterMove(id, cut, 'there')
  await eventually(async () =>
    expect((await rig.journal().reads.submission(cut.clientMessageId))?.handedOverAt).toBeDefined()
  )
  expect(await rig.handoff(draft.messageId)).toBeUndefined()
  await rig.settleAccepted(cut.clientMessageId, 'continued')
  expect((await pending).outcome).toBe('continued')
  await eventually(async () =>
    expect((await rig.handoff(draft.messageId))?.handedOverAt).toBeDefined()
  )
})

it('retains ownership while the provider cannot prove exit', async () => {
  await busy(false)
  rig.closeSession.mockResolvedValueOnce(false)
  expect(await rig.host.stopForMove(id, hostTestOperationId())).toEqual({ agent: 'unproven' })
  expect(rig.store.requireWritableRecord(id).lease.claimStatus).not.toBe('released')
})

it('continues a handed-over send without a turn after reopening the journal', async () => {
  await setup()
  const message = await rig.workingSend()
  rig.closeSession.mockImplementationOnce(async (_, observe) => {
    observe?.({ root: 'exited', workload: 'exited' })
    return true
  })
  const stopped = await rig.host.stopForMove(id, hostTestOperationId())
  if (stopped.agent !== 'gone' || stopped.commands !== 'ended' || !stopped.cut) {
    throw new Error('missing cut')
  }
  const { cut } = stopped
  expect(cut.work).toEqual({ kind: 'submission', id: message })
  await rig.crashRestartHostFromDisk()
  const resume = rig.host.continueAfterMove(id, cut, 'there')
  await eventually(async () =>
    expect((await rig.journal().reads.submission(cut.clientMessageId))?.handedOverAt).toBeDefined()
  )
  await rig.settleAccepted(cut.clientMessageId, 'continued')
  expect((await resume).outcome).toBe('continued')
})

it.each([true, false])(
  'after a successful reply, only outstanding helpers need continuation (helper %s)',
  async (helper) => {
    await busy(false)
    if (helper) {
      await finishReply()
      rig.host.publishChildWorkEvidence(id, [
        {
          type: 'live',
          observedAt: now,
          child: {
            handle: { idKind: 'task_id', id: 'helper' },
            kind: 'agent',
            residency: 'background',
            state: 'working',
            stoppable: true
          }
        }
      ])
    }
    rig.closeSession.mockImplementationOnce(async (_, observe) => {
      if (!helper) {
        await finishReply()
      }
      observe?.({ root: 'exited', workload: 'exited' })
      return true
    })
    const stopped = await rig.host.stopForMove(id, hostTestOperationId())
    expect(stopped).toMatchObject({
      agent: 'gone',
      cut: helper ? { work: { kind: 'turn', id: 'work' } } : null
    })
  }
)

it.each([
  ['came along', 'moved-from', false, 'This chat moved to another computer.'],
  ['came along again', 'moved-from-again', false, 'This chat moved to another computer.'],
  ['was cut here after the chat arrived', 'moved-from', true, 'This chat could not be moved.']
])(
  'Continue tells the agent where it works when the reply %s',
  async (_, row, arrivedFirst, words) => {
    await setup()
    const arrive = () =>
      rig.journal().appendItem(
        { provider: 'orca', clientMessageId: row },
        { kind: 'status', presentation: 'moved-from', text: 'Moved from Laptop' },
        {
          fence: rig.store.requireWritableRecord(id).lease.runtimeFence,
          turnScope: AGENT_JOURNAL_THREAD_SCOPE
        }
      )
    if (arrivedFirst) {
      await arrive()
    }
    await startCodexTurn(await rig.workingSend())
    await rig.host.stopForMove(id, hostTestOperationId())
    if (!arrivedFirst) {
      await arrive()
    }
    const read = rig.store.getRecord.bind(rig.store)
    vi.spyOn(rig.store, 'getRecord').mockImplementation((sessionId) => ({
      ...read(sessionId)!,
      movedFrom: { installationId: 'machine', sessionId: 'original', label: 'Laptop' }
    }))
    const cut = await rig.journal().reads.orcaStopCut()
    await rig.host.restartResume.continueInterrupted(id, cut!.turnItemId)
    const { items } = await readTestJournalSnapshot(rig.journal())
    const asked = items.findLast(({ body }) => body.kind === 'message' && body.role === 'user')
    expect(asked?.body).toMatchObject({ blocks: [{ text: expect.stringContaining(words) }] })
  }
)
