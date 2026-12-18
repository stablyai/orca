import { afterEach, expect, it } from 'vitest'
import { BotFailureError } from '../../../../../shared/bots/bot-failure-copy'
import { queuedMessageReturnedNotice } from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION } from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

it('returns a queued card its turn ended for, and later sends still start a turn', async () => {
  const refused = new Set<string>()
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: {
      assertQueuedMessageAllowed: (_sessionId: string, messageId: string) => {
        if (refused.has(messageId)) {
          throw new BotFailureError('groupTurnInactive')
        }
      }
    }
  })
  rig = current
  const running = await current.workingSend()
  const queued = await current.send('Behind the running turn', 'queue-if-active').result
  if (!queued.ok || !('queued' in queued.value)) {
    throw new Error('expected the send to queue')
  }
  const { messageId } = queued.value.queued
  await current.stop()
  refused.add(messageId)
  const later = current.send('After the stop')
  expect(await later.result).toMatchObject({ ok: true })
  await current.settleAccepted(running, 'running')
  await current.settleAccepted(later.id, 'later')
  const journal = current.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)!.journal
  await eventually(async () =>
    expect(await journal.queuedMessages.get(messageId)).toMatchObject({
      state: 'returned',
      holdReason: null
    })
  )
  const card = await journal.queuedMessages.get(messageId)
  expect(
    queuedMessageReturnedNotice(
      {
        returnedReason: card!.returnedReason,
        returnedRejection: card!.returnedRejection ?? undefined
      },
      undefined,
      []
    )
  ).toBe('withdrawn')
})
