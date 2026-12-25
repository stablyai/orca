import { expect, it } from 'vitest'
import { settledStructuredSendAnswer } from '../../delivery/structured-agent-session-queued-send-answer'
import { persistRewindRecord } from '../../rewind/structured-rewind-record'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from './structured-agent-session-queued-message-rig.test-fixture'

it('proves a send was never taken only after sends still waiting their turn', async () => {
  const rig = await createQueuedMessageTestRig()
  try {
    await rig.workingSend()
    const earlierWork = Promise.withResolvers<void>()
    void rig.host.serialize(SESSION, () => earlierWork.promise)
    const waiting = rig.send('arrived behind earlier work')
    expect(await rig.host.sendAnswer(SESSION, waiting.id)).toEqual({ kind: 'absent' })

    const answer = settledStructuredSendAnswer(rig.host, SESSION, waiting.id)
    earlierWork.resolve()
    expect((await answer).kind).not.toBe('absent')
    const neverSent = `${waiting.id.slice(0, -1)}${waiting.id.endsWith('0') ? '1' : '0'}`
    expect(await settledStructuredSendAnswer(rig.host, SESSION, neverSent)).toEqual({
      kind: 'absent'
    })
    await waiting.result
  } finally {
    await rig.dispose()
  }
})

it('does not prove a send was never taken while it waits off the lane for an agent start', async () => {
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

    const whileHeld = await settledStructuredSendAnswer(rig.host, SESSION, held.id)
    releaseStart()
    expect(whileHeld).toEqual({ kind: 'unreadable' })
    expect(await held.result).toMatchObject({ ok: true })
    expect(await settledStructuredSendAnswer(rig.host, SESSION, held.id)).toEqual({
      kind: 'waiting'
    })
  } finally {
    await rig.dispose()
  }
})
