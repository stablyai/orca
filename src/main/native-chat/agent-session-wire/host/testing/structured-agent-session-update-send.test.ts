import { expect, it } from 'vitest'
import { registerPooledProviderRelayChat } from '../../../../provider-relay/provider-relay-pooled-chats'
import { bindOrcadStopTerminalAdmission } from '../../../../orcad/host-lifecycle/managed-stop/orcad-stop-terminal-admission'
import { TerminalUpdateAdmission } from '../../../../runtime/terminal/stop/terminal-update-admission'
import { createTestParams } from './structured-agent-session-create.test-fixture'
import {
  HOST_TEST_SESSION,
  hostTestOperationId,
  hostTestMessage
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { restTestSend } from './structured-agent-session-rest-test-rig.test-fixture'

it('only admits fresh work on an established relay while the server is fenced', async () => {
  const rig = await createQueuedMessageTestRig()
  const admission = new TerminalUpdateAdmission()
  bindOrcadStopTerminalAdmission(admission)
  const { sessions } = rig.host.collaboratorsForTests()
  try {
    await eventually(() => expect(sessions.get(HOST_TEST_SESSION)?.child?.phase).toBe('ready'))
    const message = restTestSend('Finish the review')
    admission.close(60_000, 'update')
    expect(await rig.host.send(QUEUED_RIG_CALLER, message)).toMatchObject({
      ok: false,
      refusal: { code: 'execution_owner_reconciling' }
    })
    const unregister = registerPooledProviderRelayChat(HOST_TEST_SESSION, {
      keepable: () => true,
      reattached: () => false,
      detachForQuit: async () => true
    })
    try {
      expect(await rig.host.send(QUEUED_RIG_CALLER, message)).toMatchObject({
        ok: true,
        replayed: false
      })
    } finally {
      unregister()
    }
  } finally {
    admission.close(0, 'update')
    await rig.dispose()
  }
})

it('keeps a send retryable when the update fence closes before its first journal write', async () => {
  const rig = await createQueuedMessageTestRig()
  const admission = new TerminalUpdateAdmission()
  bindOrcadStopTerminalAdmission(admission)
  try {
    const { host } = rig
    await host.flushStreamedEvents(HOST_TEST_SESSION)
    await host.collaboratorsForTests().conversationDelivery.loop.wake(HOST_TEST_SESSION)
    await eventually(async () =>
      expect(await host.assessUpdateChats()).toEqual({ blockedIds: [], needsRelay: false })
    )
    const assessment = await host.assessUpdateChats(() => true)
    expect(assessment.recheckBeforeStop?.(false)).toBe(true)
    const message = restTestSend('Continue the review')
    const blocked = await host.send(QUEUED_RIG_CALLER, {
      ...message,
      beforeRun: () => {
        admission.close(60_000, 'update')
      }
    })
    expect(blocked).toMatchObject({ ok: false, refusal: { code: 'execution_owner_reconciling' } })
    expect(await rig.submission(message.envelope.clientOperationId)).toBeUndefined()
    admission.close(0, 'update')
    // A terminal count still fences starts, but the original chat can take this retry.
    await admission.closeAndCount({ durationMs: 60_000 }, async () => 0)
    expect(admission.isClosed()).toBe(true)
    expect(await host.send(QUEUED_RIG_CALLER, message)).toMatchObject({ ok: true, replayed: false })
    expect(assessment.recheckBeforeStop?.(false)).toBe(false)
    admission.close(0)
    admission.close(60_000, 'update')
    expect(await host.send(QUEUED_RIG_CALLER, message)).toMatchObject({ ok: true, replayed: true })
  } finally {
    admission.close(0, 'update')
    await rig.dispose()
  }
})

it('counts a chat before registration and leaves its fenced opening message retryable', async () => {
  const rig = await createQueuedMessageTestRig()
  const admission = new TerminalUpdateAdmission()
  bindOrcadStopTerminalAdmission(admission)
  const id = 'opening-chat'
  const firstMessage = { clientMessageId: hostTestOperationId(), body: hostTestMessage('Review') }
  const params = createTestParams(firstMessage, {}, id)
  try {
    const { host } = rig
    const blocked = await host.create(QUEUED_RIG_CALLER, params, {
      firstMessage,
      beforeFirstMessage: async () => {
        admission.close(60_000, 'update')
        expect((await host.assessUpdateChats()).blockedIds).toContain(id)
      }
    })
    expect(blocked).toMatchObject({ ok: false, refusal: { code: 'execution_owner_reconciling' } })
    admission.close(0, 'update')
    expect(await host.create(QUEUED_RIG_CALLER, params, { firstMessage })).toMatchObject({
      ok: true,
      replayed: false
    })
  } finally {
    admission.close(0, 'update')
    await rig.dispose()
  }
})
