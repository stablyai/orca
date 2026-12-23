import { afterEach, expect, it, vi } from 'vitest'
import type { AgentJournalSubmission } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY } from '../../../../../../shared/agent-session/requests/agent-session-current-requests-capability'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  call,
  clearStructuredHostStub,
  hostStub
} from '../protocol/structured-agent-session-rpc.test-fixture'
import {
  FINGERPRINT,
  OPERATION,
  STRUCTURED_CLIENT,
  STRUCTURED_MOBILE_CLIENT,
  envelope,
  sendParams
} from '../protocol/structured-agent-session-rpc-client.test-fixture'

// Phones from 0.0.57 also advertise current requests and draw a later rejection in place.
const CURRENT_PHONE = {
  ...STRUCTURED_MOBILE_CLIENT,
  clientCapabilities: [
    ...STRUCTURED_MOBILE_CLIENT.clientCapabilities,
    AGENT_SESSION_CURRENT_REQUESTS_CLIENT_CAPABILITY
  ]
}

const pendingSubmission: AgentJournalSubmission = {
  clientMessageId: OPERATION,
  fence: 1,
  payloadFingerprint: FINGERPRINT,
  dispatchState: 'pending',
  handoverRecorded: true,
  providerItemId: null,
  reason: null,
  submittedAt: 1,
  resolvedAt: null
}

// The handover never lands: the agent is still starting.
function installStartingAgentHost() {
  const waitForSendSettlement = vi.fn(() => new Promise<undefined>(() => {}))
  setStructuredAgentSessionHost(
    Object.assign(hostStub(), {
      sessionAgent: () => 'codex',
      send: async () => ({
        ok: true,
        replayed: false,
        fence: 1,
        cursor: { epoch: 'epoch-a', sequence: 2 },
        value: { clientMessageId: OPERATION, submission: pendingSubmission }
      }),
      waitForSendSettlement
    })
  )
  return waitForSendSettlement
}

afterEach(clearStructuredHostStub)

it('answers a current phone with the pending receipt while the agent is still starting', async () => {
  const waitForSendSettlement = installStartingAgentHost()

  await expect(call('agentSession.send', sendParams(), CURRENT_PHONE)).resolves.toMatchObject({
    ok: true,
    result: { value: { clientMessageId: OPERATION, submission: pendingSubmission } }
  })
  expect(waitForSendSettlement).not.toHaveBeenCalled()
})

it.each([
  // These callers cannot show a later rejection, so the reply must carry it.
  { caller: 'an older phone', client: STRUCTURED_MOBILE_CLIENT },
  { caller: 'a runtime client', client: STRUCTURED_CLIENT }
])('holds the reply to $caller until the send settles', async ({ client }) => {
  const waitForSendSettlement = installStartingAgentHost()
  const reply = vi.fn()

  void call('agentSession.send', sendParams(), client).then(reply)

  await vi.waitFor(() => expect(waitForSendSettlement).toHaveBeenCalled())
  expect(reply).not.toHaveBeenCalled()
})

it('refuses to queue a compact on a group member outside its room, where it could never run', async () => {
  const conversationCommand = vi.fn()
  setStructuredAgentSessionHost(Object.assign(hostStub(), { conversationCommand }))
  await expect(
    call('agentSession.conversationCommand', {
      envelope: envelope({ sessionId: 'bot-group-member-scout' }),
      command: 'compact',
      delivery: 'queue-if-active'
    })
  ).resolves.toMatchObject({
    ok: false,
    error: { message: expect.stringContaining('Send through the group conversation') }
  })
  expect(conversationCommand).not.toHaveBeenCalled()
})
