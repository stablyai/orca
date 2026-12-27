import { withdrawUnrecordedSend } from '../../delivery/structured-agent-session-withdraw-unrecorded-send'
import { expect, it } from 'vitest'
import { structuredAgentSessionMessageSendMutation } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  HOST_TEST_SESSION as sessionId,
  hostTestMessage,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from './structured-agent-session-queued-message-rig.test-fixture'

it('allows only one of restoring an interrupted send and admitting its delayed request', async () => {
  const rig = await createQueuedMessageTestRig({ restartable: true })
  try {
    const text = 'Review\n\n> passage\n\ncomment'
    const original = hostTestOperationId()
    const request = structuredAgentSessionMessageSendMutation({
      sessionId,
      clientOperationId: original,
      expectedRuntimeFence: 1,
      body: hostTestMessage(text)
    })
    const withdraw = (id: string) => withdrawUnrecordedSend(rig.host, sessionId, id, 'reopened')
    expect(await withdraw(original)).toBe(true)
    await rig.crashRestartHostFromDisk()
    expect(await withdraw(original)).toBe(true)
    const retry = rig.send(text)
    expect(await retry.result).toMatchObject({ ok: true })
    await rig.settleAccepted(retry.id, 'restored')
    expect(await withdraw(retry.id)).toBe(false)
    const late = await rig.host.send(QUEUED_RIG_CALLER, { ...request, userSend: true })
    expect(late).toMatchObject({ ok: false, refusal: { code: 'agent_session_operation_conflict' } })
    expect(await rig.host.reads.sendAnswer(sessionId, original)).toEqual({ kind: 'refused' })
    expect(await rig.host.reads.sendAnswer(sessionId, retry.id)).toEqual({ kind: 'accepted' })
    expect(await rig.submission(original)).toBeUndefined()
  } finally {
    await rig.dispose()
  }
})
