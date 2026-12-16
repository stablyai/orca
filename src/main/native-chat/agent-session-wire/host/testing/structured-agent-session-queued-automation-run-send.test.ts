import { afterEach, expect, it } from 'vitest'
import { QUEUED_MESSAGE_PAUSED_SEND_FAILED } from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

const automationRun = {
  origin: 'automation-run' as const,
  automationRun: {
    runId: 'run-1',
    automation: {
      id: 'auto-1',
      name: 'Watch PR',
      enabled: true,
      nextRunAt: 0,
      updatedAt: 0,
      dtstart: 0,
      rrule: '',
      workspaceId: null
    },
    trigger: 'manual' as const,
    instructionsLength: 3
  }
}

it('sends a held automation run after the running turn, never into it, ahead of later follow-ups', async () => {
  const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
  rig = current
  const running = await current.workingSend()
  // A run that failed to send, held behind the turn as the bot host writes it.
  const run = 'automation-run-card'
  await current.journal().queuedMessages.insert({
    messageId: run,
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'run' }],
      ...automationRun
    },
    holdReason: QUEUED_MESSAGE_PAUSED_SEND_FAILED,
    deliveryMode: 'queue'
  })
  const sent = await current.send('typed follow-up', 'queue-if-active').result
  if (!sent.ok || !('queued' in sent.value)) {
    throw new Error('expected the follow-up to queue')
  }
  const typed = sent.value.queued.messageId
  const before = current.dispatch.mock.calls.length

  expect(await current.sendNow(run)).toMatchObject({
    ok: true,
    value: { queued: { messageId: run } }
  })
  expect(await current.journal().queuedMessages.get(run)).toMatchObject({
    state: 'waiting',
    deliveryMode: 'queue',
    holdReason: null
  })
  expect(current.dispatch.mock.calls).toHaveLength(before)

  await current.settleAccepted(running, 'running')
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
  const runSubmission = await current.handoffId(run)
  expect(current.dispatch.mock.calls[before]![0].clientMessageId).toBe(runSubmission)
  await current.settleAccepted(runSubmission, 'run')
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 2))
  expect(current.dispatch.mock.calls[before + 1]![0].clientMessageId).toBe(
    await current.handoffId(typed)
  )
})
