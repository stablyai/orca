import { expect, it } from 'vitest'
import {
  createRestTestRig,
  REST_TEST_CALLER,
  type RestTestRig
} from './structured-agent-session-rest-test-rig.test-fixture'
import { createTestParams } from './structured-agent-session-create.test-fixture'
import {
  HOST_TEST_SESSION,
  hostTestMessage
} from './structured-agent-session-host-test-data.test-fixture'

it('persists the opening owner before the founding record is published and retains it on reopen', async () => {
  let rig: RestTestRig | undefined
  try {
    rig = await createRestTestRig({
      captureBotUsageOwner: (sessionId, foundingLocation) => {
        const location = rig?.store.getConversation(sessionId)?.location ?? foundingLocation
        return location?.workspaceId === 'workspace-1'
          ? { kind: 'bot', botId: 'bot-a', chatSessionId: sessionId }
          : { kind: 'unknown', reason: 'unavailable' }
      }
    })
    const firstMessage = { clientMessageId: 'opening', body: hostTestMessage('work') }
    expect(rig.store.getConversation(HOST_TEST_SESSION)).toBeNull()
    expect(
      await rig.host.create(REST_TEST_CALLER, createTestParams(firstMessage), { firstMessage })
    ).toMatchObject({ ok: true })
    const journal = rig.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)!.journal
    expect((await journal.reads.submission('opening'))?.botUsageOwner).toEqual({
      kind: 'bot',
      botId: 'bot-a',
      chatSessionId: 'session-alpha'
    })
    await rig.restart()
    expect(
      await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
    ).toMatchObject({ ok: true })
    const reopened = rig.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)!.journal
    expect((await reopened.reads.submission('opening'))?.botUsageOwner).toEqual({
      kind: 'bot',
      botId: 'bot-a',
      chatSessionId: 'session-alpha'
    })
  } finally {
    await rig?.dispose()
  }
})
