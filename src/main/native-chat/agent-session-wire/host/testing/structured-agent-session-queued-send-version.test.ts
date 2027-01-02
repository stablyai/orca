import { expect, it, onTestFinished, vi } from 'vitest'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  QueuedMessageDeleteParams,
  QueuedMessageSendParams
} from '#shared/rpc-contract/structured-agent-session/structured-agent-session-core-params'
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
      QueuedMessageSendParams.parse({
        envelope: rig.envelope(fields, 'agentSession.queuedMessageSend', id),
        ...fields
      })
    )
  }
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

it('refuses a replacement delete after another device saves an edit between hold check and delete', async () => {
  const rig = await createQueuedMessageTestRig()
  onTestFinished(() => rig.dispose())
  await rig.workingSend()
  const { id: messageId, result } = rig.send('original', 'queue-if-active')
  expect(await result).toMatchObject({ ok: true, value: { queued: { messageId } } })
  const original = await rig.journal().queuedMessages.get(messageId)
  const originalFingerprint = original!.fingerprint

  const hold = { sessionId, messageId, editId: hostTestOperationId() }
  expect(
    await rig.host.queued.queuedMessageEditHold(QUEUED_RIG_CALLER, {
      ...hold,
      action: 'acquire',
      expectedBodyFingerprint: originalFingerprint
    })
  ).toMatchObject({ status: 'held' })

  const rivalEdit = {
    messageId,
    expectedBodyFingerprint: originalFingerprint,
    text: 'saved by device B'
  }
  const rivalSaved = await rig.host.queued.queuedMessageUpdate(
    { callerKey: 'device-b' },
    {
      ...rivalEdit,
      envelope: rig.envelope(rivalEdit, 'agentSession.queuedMessageUpdate', hostTestOperationId())
    }
  )
  expect(rivalSaved).toMatchObject({ ok: true, value: { status: 'updated' } })

  const staleDeleteId = hostTestOperationId()
  const staleFields = { messageId, expectedBodyFingerprint: originalFingerprint }
  const staleDelete = () =>
    rig.host.queued.queuedMessageDelete(
      QUEUED_RIG_CALLER,
      QueuedMessageDeleteParams.parse({
        envelope: rig.envelope(staleFields, 'agentSession.queuedMessageDelete', staleDeleteId),
        ...staleFields
      })
    )
  expect(await staleDelete()).toMatchObject({
    ok: true,
    value: { deleted: false, messageId, disposition: 'changed' }
  })
  expect(await staleDelete()).toMatchObject({
    ok: true,
    replayed: true,
    value: { deleted: false, messageId, disposition: 'changed' }
  })
  expect(await rig.journal().queuedMessages.get(messageId)).toMatchObject({
    state: 'waiting',
    body: { blocks: [{ type: 'text', text: 'saved by device B' }] }
  })

  // Direct atomic queue-withdraw also refuses a stale fingerprint and leaves later edit holds intact.
  if (!rivalSaved.ok || rivalSaved.value.status !== 'updated') {
    throw new Error('expected device B edit to save')
  }
  const laterEditor = { callerKey: 'device-c' }
  const laterHold = { sessionId, messageId, editId: hostTestOperationId() }
  expect(
    await rig.host.queued.queuedMessageEditHold(laterEditor, {
      ...laterHold,
      action: 'acquire',
      expectedBodyFingerprint: rivalSaved.value.fingerprint
    })
  ).toMatchObject({ status: 'held' })
  expect(
    await rig.journal().queuedMessages.withdraw([messageId], undefined, false, originalFingerprint)
  ).toEqual([])
  expect(await rig.journal().queuedMessages.editHeld(messageId)).toBe(true)

  // Even when a concurrent update lands between the pre-check read and the SQLite withdraw transaction,
  // queue-withdraw refuses atomically and records a no-op 'changed' receipt instead of a deletion receipt.
  const racedDeleteId = hostTestOperationId()
  const racedFields = { messageId, expectedBodyFingerprint: originalFingerprint }
  const racedDelete = () =>
    rig.host.queued.queuedMessageDelete(
      QUEUED_RIG_CALLER,
      QueuedMessageDeleteParams.parse({
        envelope: rig.envelope(racedFields, 'agentSession.queuedMessageDelete', racedDeleteId),
        ...racedFields
      })
    )
  const getSpy = vi.spyOn(rig.journal().queuedMessages, 'get').mockResolvedValueOnce(original)
  try {
    expect(await racedDelete()).toMatchObject({
      ok: true,
      value: { deleted: false, messageId, disposition: 'changed' }
    })
  } finally {
    getSpy.mockRestore()
  }
  expect(await racedDelete()).toMatchObject({
    ok: true,
    replayed: true,
    value: { deleted: false, messageId, disposition: 'changed' }
  })
  expect(await rig.journal().queuedMessages.get(messageId)).toMatchObject({
    state: 'waiting',
    body: { blocks: [{ type: 'text', text: 'saved by device B' }] }
  })

  // Explicit user Delete omits expectedBodyFingerprint and remains unconditional.
  const explicitDeleteId = hostTestOperationId()
  expect(
    await rig.host.queued.queuedMessageDelete(
      QUEUED_RIG_CALLER,
      QueuedMessageDeleteParams.parse({
        envelope: rig.envelope({ messageId }, 'agentSession.queuedMessageDelete', explicitDeleteId),
        messageId
      })
    )
  ).toMatchObject({ ok: true, value: { deleted: true, messageId } })
  expect(await rig.journal().queuedMessages.get(messageId)).toMatchObject({ state: 'withdrawn' })
})
