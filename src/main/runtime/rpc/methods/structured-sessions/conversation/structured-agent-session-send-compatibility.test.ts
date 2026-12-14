import { afterEach, expect, it, vi } from 'vitest'
import {
  PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY
} from '../../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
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

const PI_CAPABLE_PHONE = {
  ...CURRENT_PHONE,
  clientCapabilities: [
    ...CURRENT_PHONE.clientCapabilities,
    STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY,
    PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY
  ]
}

const CAPABILITY_MISSING = {
  ok: false,
  error: {
    message: 'structured_agent_session_unsupported',
    data: {
      refusal: {
        code: 'structured_agent_session_unsupported',
        details: { reason: 'clientCapabilityMissing' }
      }
    }
  }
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

function installStagedPiSwitchHost() {
  const host = hostStub()
  const send = vi.fn(async () => ({
    ok: true,
    replayed: false,
    fence: 1,
    cursor: { epoch: 'epoch-a', sequence: 2 },
    value: { clientMessageId: OPERATION, submission: pendingSubmission }
  }))
  Object.assign(host, { sessionAgent: () => 'codex', send })
  Object.assign(host.deps.store, {
    getRecord: () => ({
      provider: 'codex',
      stagedTargetSelection: { agent: 'pi' }
    })
  })
  setStructuredAgentSessionHost(host)
  return send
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

it('refuses a client without Pi capability when the session has a staged switch to Pi', async () => {
  const send = installStagedPiSwitchHost()

  await expect(call('agentSession.send', sendParams(), CURRENT_PHONE)).resolves.toMatchObject(
    CAPABILITY_MISSING
  )
  expect(send).not.toHaveBeenCalled()
})

it('allows a Pi-capable client to send on a session with a staged switch to Pi', async () => {
  const send = installStagedPiSwitchHost()

  await expect(call('agentSession.send', sendParams(), PI_CAPABLE_PHONE)).resolves.toMatchObject({
    ok: true
  })
  expect(send).toHaveBeenCalledOnce()
})

it('does not block a usage-limit continuation that does not inherit the staged Pi switch', async () => {
  const send = installStagedPiSwitchHost()

  await expect(
    call(
      'agentSession.send',
      { ...sendParams(), usageLimitContinuationOfTurnItemId: 'turn-1' },
      CURRENT_PHONE
    )
  ).resolves.toMatchObject({ ok: true })
  expect(send).toHaveBeenCalledOnce()
})
