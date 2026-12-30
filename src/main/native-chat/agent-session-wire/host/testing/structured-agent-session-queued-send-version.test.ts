import { expect, it, onTestFinished } from 'vitest'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  QueuedMessageSendParams,
  SendParams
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

it('refuses a manual draft if work wins admission or the original context is gone', async () => {
  const rig = await createQueuedMessageTestRig()
  onTestFinished(() => rig.dispose())
  const history = await rig.host.history({ sessionId, direction: 'tail' })
  if (!history.ok) {
    throw new Error('No history')
  }
  const ask = (epoch: string) => {
    const fields = {
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Saved question' }] },
      requireIdleContext: { epoch, sequence: 0 }
    } as const
    return rig.host.send(
      QUEUED_RIG_CALLER,
      SendParams.parse({
        ...fields,
        envelope: rig.envelope(fields, 'agentSession.send', hostTestOperationId())
      })
    )
  }
  expect(await ask('replaced')).toMatchObject({
    ok: false,
    refusal: { details: { reason: 'continuationSuperseded' } }
  })
  await rig.workingSend()
  expect(await ask(history.page.epoch)).toMatchObject({
    ok: false,
    refusal: { details: { reason: 'messagesUnsettled' } }
  })
  expect(await rig.drafts()).toEqual([])
})
