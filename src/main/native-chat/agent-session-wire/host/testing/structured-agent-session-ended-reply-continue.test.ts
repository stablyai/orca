import { afterEach, expect, it } from 'vitest'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionMessagePayload } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { SendParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-core-params'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import {
  HOST_TEST_SESSION as SESSION,
  hostTestMessage,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendFailedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

it('continues an ended reply once when two devices press Continue', async () => {
  rig = await createQueuedMessageTestRig()
  const { host, store, envelope } = rig
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  const { journal } = await host.conversation(SESSION)
  const fence = store.getRecord(SESSION)!.lease.runtimeFence
  await appendFailedTurn(
    journal,
    { fence, name: 'cut' },
    agentSessionFailureFact('providerResponseFailed', { replyEnd: 'outputLimit' })
  )
  const failedTurnContinuationOfTurnItemId = agentJournalItemKey({
    provider: 'orca',
    clientMessageId: 'cut'
  })
  const press = () => {
    const body = hostTestMessage('Continue')
    const fields = { body: agentSessionMessagePayload(body), failedTurnContinuationOfTurnItemId }
    const params = {
      envelope: envelope(fields, 'agentSession.send', hostTestOperationId()),
      ...fields
    }
    expect(SendParams.safeParse(params).error).toBeUndefined()
    return host.send(QUEUED_RIG_CALLER, { ...params, body, userSend: true })
  }
  const pressed = await Promise.all([press(), press()])
  expect(pressed.map((result) => result.ok).sort()).toEqual([false, true])
  expect(pressed.find((result) => !result.ok)).toMatchObject({
    refusal: { details: { reason: 'continuationSuperseded' } }
  })
  expect(await press()).toMatchObject({ ok: false })
})
