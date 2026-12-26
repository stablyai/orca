import { expect, it } from 'vitest'
import { persistRewindRecord } from '../../rewind/structured-rewind-record'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestOperationId,
  hostTestSendParams
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from './structured-agent-session-queued-message-rig.test-fixture'

it('never runs a copy that arrives after its send was closed as never taken', async () => {
  const rig = await createQueuedMessageTestRig()
  try {
    await rig.workingSend()
    const sendAs = (id: string, text: string) =>
      rig.host.send(QUEUED_RIG_CALLER, { ...hostTestSendParams(text, id), userSend: true })
    const lostId = hostTestOperationId()
    const closing = rig.host.closeLostSend(SESSION, lostId)
    const duringClose = sendAs(lostId, 'arrives during the close')
    expect(await closing).toEqual({ kind: 'absent' })
    const afterClose = sendAs(lostId, 'arrives after the close')
    for (const late of [duringClose, afterClose]) {
      expect(await late).toMatchObject({
        ok: false,
        refusal: { details: { reason: 'operationRefusedEarlier' } }
      })
    }
    expect(await rig.host.reads.sendAnswer(SESSION, lostId)).toEqual({ kind: 'absent' })

    const recorded = rig.send('was taken')
    expect(await recorded.result).toMatchObject({ ok: true })
    expect((await rig.host.closeLostSend(SESSION, recorded.id)).kind).toBe('waiting')
    expect(await sendAs(recorded.id, 'was taken')).toMatchObject({
      ok: true,
      replayed: true
    })
  } finally {
    await rig.dispose()
  }
})

it('does not close a send that is waiting for an agent start', async () => {
  const rig = await createQueuedMessageTestRig({ restartable: true })
  try {
    await rig.host.close(SESSION, 'evict')
    // Opened first, as opening the chat would settle the rewind.
    await rig.host.conversation(SESSION)
    const fence = rig.store.getConversation(SESSION)!.currentFence
    await persistRewindRecord(rig.store, SESSION, fence, {
      operationId: hostTestOperationId(),
      callerKey: QUEUED_RIG_CALLER.callerKey,
      itemId: 'item-1',
      expectedEpoch: 'epoch-1',
      portable: true,
      phase: 'prepared'
    })
    const releaseStart = rig.holdNextStart()
    const starting = Promise.withResolvers<void>()
    rig.starts.mockImplementation(() => starting.resolve())
    const held = rig.send('waits for the agent')
    await starting.promise

    const whileHeld = await rig.host.closeLostSend(SESSION, held.id)
    releaseStart()
    expect(whileHeld).toEqual({ kind: 'unreadable' })
    expect(await held.result).toMatchObject({ ok: true })
  } finally {
    await rig.dispose()
  }
})
