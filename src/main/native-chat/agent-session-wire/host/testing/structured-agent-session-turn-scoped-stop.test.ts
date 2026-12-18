import { afterEach, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { readTestJournalSnapshot } from '../../../agent-session-journal/journal-observation.test-support'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

it('stops only the named turn and leaves child background work and queued cards alone', async () => {
  const stopBackgroundTasks = vi.fn(async () => ({ cancelled: true }))
  const current = await createQueuedMessageTestRig({
    wrapAdapter: (scripted) => ({ ...scripted, stopBackgroundTasks })
  })
  rig = current
  const running = await current.workingSend()
  await current.settleAccepted(running, 'running')
  const turnId = 'turn-of-running'
  await current.journal().appendItem(
    { provider: 'codex', threadId: THREAD, turnId, ordinal: 0 },
    {
      kind: 'turn',
      turnId,
      startedAt: HOST_TEST_NOW,
      userItemId: agentJournalSubmissionKey(running),
      state: 'running'
    },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  const queued = await current.send('follow-up', 'queue-if-active').result
  if (!queued.ok || !('queued' in queued.value)) {
    throw new Error('expected the follow-up to queue')
  }
  const { messageId } = queued.value.queued
  const child = current.host.collaboratorsForTests().sessions.get(SESSION)!.child
  expect(child).toBeTruthy()

  const fields = { turnId }
  const stopped = await current.host.cancel(QUEUED_RIG_CALLER, {
    envelope: current.envelope(fields, 'agentSession.cancel', hostTestOperationId()),
    turnId
  })
  expect(stopped).toMatchObject({ ok: true, value: { turnId, cancelled: true } })
  expect(current.cancelTurn).toHaveBeenCalledTimes(1)
  expect(current.cancelTurn.mock.calls[0]![0]).toMatchObject({ sessionId: SESSION, turnId })
  expect(current.closeSession).not.toHaveBeenCalled()
  expect(stopBackgroundTasks).not.toHaveBeenCalled()
  expect(current.host.collaboratorsForTests().sessions.get(SESSION)!.child).toBe(child)
  expect(await current.journal().queuedMessages.get(messageId)).toMatchObject({ state: 'waiting' })
  const snapshot = await readTestJournalSnapshot(current.journal())
  const turn = snapshot.items.find(
    (item) => item.body.kind === 'turn' && item.body.turnId === turnId
  )
  expect(turn?.body).toMatchObject({ state: 'interrupted' })

  expect(await current.stop()).toMatchObject({ ok: true })
  await eventually(() => expect(current.closeSession).toHaveBeenCalled())
})
