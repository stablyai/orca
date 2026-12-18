import { afterEach, expect, it } from 'vitest'
import { QUEUED_MESSAGE_PAUSED_SEND_FAILED } from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { HOST_TEST_SESSION as SESSION } from './structured-agent-session-host-test-data.test-fixture'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

it('sends a held automation run as its own turn while the agent is idle', async () => {
  const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
  rig = current
  const run = 'automation-run-card'
  await current.journal().queuedMessages.insert({
    messageId: run,
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'run' }],
      origin: 'automation-run',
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
        trigger: 'manual',
        instructionsLength: 3
      }
    },
    deliveryMode: 'queue',
    holdReason: QUEUED_MESSAGE_PAUSED_SEND_FAILED
  })
  const before = current.dispatch.mock.calls.length

  expect(await current.sendNow(run)).toMatchObject({ ok: true, value: { submission: {} } })
  const sent = await current.handoffId(run)
  await eventually(() => {
    if (current.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase === 'starting') {
      current.proveOpen()
    }
    expect(current.dispatch.mock.calls.slice(before).map(([call]) => call.clientMessageId)).toEqual(
      [sent]
    )
  })
})
