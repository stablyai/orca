import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import { expect, it } from 'vitest'
import {
  busy,
  setup,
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

it('keeps command uncertainty separate from a released writer', async () => {
  await busy(false)
  rig.closeSession.mockImplementationOnce(async (_, observe) => {
    observe?.({ root: 'exited', workload: 'live' })
    return true
  })
  expect(await rig.host.stopForMove(id, hostTestOperationId())).toMatchObject({
    agent: 'gone',
    commands: 'unproven'
  })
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
    const finish = async () => {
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
    if (helper) {
      await finish()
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
        await finish()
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
