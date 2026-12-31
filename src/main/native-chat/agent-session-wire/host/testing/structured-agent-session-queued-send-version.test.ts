import { expect, it, onTestFinished } from 'vitest'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { ReviewedQueuedMessageActionParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-core-params'
import {
  HOST_TEST_SESSION as sessionId,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

it('only sends the returned draft the window reviewed, even after another window saves an edit', async () => {
  const rig = await createQueuedMessageTestRig()
  onTestFinished(() => rig.dispose())
  const active = await rig.workingSend()
  const { id: messageId, result } = rig.send('original', 'queue-if-active')
  expect(await result).toMatchObject({ ok: true, value: { queued: { messageId } } })
  await rig.journal().queuedMessages.returnStopped([messageId])
  await rig.settleAccepted(active, 'active')

  async function snapshot() {
    const history = await rig.host.history({ sessionId, direction: 'tail' })
    if (!history.ok) {
      throw new Error('expected queue history')
    }
    const card = history.page.queuedMessages![0]!
    expect(card).toMatchObject({ messageId, state: 'returned' })
    return agentSessionSendBodyFingerprint(sessionId, card.body)
  }
  const seen = await snapshot()
  const edit = { messageId, expectedBodyFingerprint: seen, text: 'edited elsewhere' }
  expect(
    await rig.host.queued.queuedMessageUpdate(
      { callerKey: 'window-2' },
      {
        ...edit,
        envelope: rig.envelope(edit, 'agentSession.queuedMessageUpdate', hostTestOperationId())
      }
    )
  ).toMatchObject({ ok: true, value: { status: 'updated' } })

  const send = (expectedBodyFingerprint: string, id: string) => {
    const fields = { messageId, expectedBodyFingerprint }
    return rig.host.queued.queuedMessageSend(
      QUEUED_RIG_CALLER,
      ReviewedQueuedMessageActionParams.parse({
        envelope: rig.envelope(fields, 'agentSession.queuedMessageSend', id),
        ...fields
      })
    )
  }
  const staleDelete = { messageId, expectedBodyFingerprint: seen }
  expect(
    await rig.host.queued.queuedMessageDelete(QUEUED_RIG_CALLER, {
      ...staleDelete,
      envelope: rig.envelope(staleDelete, 'agentSession.queuedMessageDelete', hostTestOperationId())
    })
  ).toMatchObject({
    ok: false,
    refusal: {
      code: 'agent_session_operation_invalid',
      message: 'The queue changed. Check the latest messages and try again.'
    }
  })
  const staleId = hostTestOperationId()
  expect(await send(seen, staleId)).toMatchObject({
    ok: false,
    refusal: {
      code: 'agent_session_operation_invalid',
      message: 'The queue changed. Check the latest messages and try again.'
    }
  })
  expect(await rig.submission(staleId)).toBeUndefined()
  expect(rig.dispatch).toHaveBeenCalledTimes(1)
  const refreshed = await snapshot()
  expect(refreshed).not.toBe(seen)
  const freshId = hostTestOperationId()
  expect(await send(refreshed, freshId)).toMatchObject({ ok: true })
  expect(await send(refreshed, freshId)).toMatchObject({ ok: true, replayed: true })
  await eventually(() => expect(rig.dispatch).toHaveBeenCalledTimes(2))
  expect(rig.dispatch.mock.calls[1]![0].body.blocks).toEqual([
    { type: 'text', text: 'edited elsewhere' }
  ])
})

it('retrying a saved edit keeps a later editor’s hold until they finish', async () => {
  const rig = await createQueuedMessageTestRig()
  onTestFinished(() => rig.dispose())
  const active = await rig.workingSend()
  const { id: messageId, result } = rig.send('original', 'queue-if-active')
  expect(await result).toMatchObject({ ok: true, value: { queued: { messageId } } })
  const original = await rig.journal().queuedMessages.get(messageId)
  const edit = { messageId, expectedBodyFingerprint: original!.fingerprint, text: 'revised' }
  const save = () =>
    rig.host.queued.queuedMessageUpdate(QUEUED_RIG_CALLER, {
      ...edit,
      envelope: rig.envelope(edit, 'agentSession.queuedMessageUpdate', hostTestOperationId())
    })
  const saved = await save()
  if (!saved.ok || saved.value.status !== 'updated') {
    throw new Error('expected the first edit to be saved')
  }
  const editor = { callerKey: 'window-2' }
  const hold = { sessionId, messageId, editId: hostTestOperationId() }
  expect(
    await rig.host.queued.queuedMessageEditHold(editor, {
      ...hold,
      action: 'acquire',
      expectedBodyFingerprint: saved.value.fingerprint
    })
  ).toMatchObject({ status: 'held' })

  // The first window missed its reply and presses Save again with the original fingerprint.
  expect(await save()).toMatchObject({ ok: true, value: { status: 'unchanged' } })
  await rig.settleAccepted(active, 'active')
  await rig.host.queued.refresh.andDeliver(sessionId)
  expect(await rig.handoff(messageId)).toBeUndefined()

  await rig.host.queued.queuedMessageEditHold(editor, { ...hold, action: 'release' })
  await rig.host.queued.refresh.andDeliver(sessionId)
  expect(await rig.handoff(messageId)).toMatchObject({
    queuedMessageId: messageId,
    payloadFingerprint: saved.value.fingerprint
  })
})
