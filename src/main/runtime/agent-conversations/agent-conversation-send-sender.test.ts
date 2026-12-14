import { afterEach, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { formatOrcaSessionAddress } from '../../../shared/agent-session/identity/orca-session-address'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import type { OrchestrationSessionCaller } from '../orchestration/addressing/orchestration-caller-identity'
import { createOrchestrationRpcHarness } from '../rpc/methods/orchestration/rpc-test-harness'
import { sendToAgentConversation } from './agent-conversation-send'
import { CHAT } from './agent-conversation-send-wait-turns.test-fixture'

const h = createOrchestrationRpcHarness()
let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
  h.cleanup()
  vi.restoreAllMocks()
})

it('records agent-session sends as agent messages and person sends as user messages', async () => {
  const current = await createQueuedMessageTestRig({ sessionId: CHAT })
  rig = current
  setStructuredAgentSessionHost(current.host)
  const { runtime, db } = h.setup()
  vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  const sender = testOrcaSessionId('7a8b9c0d-1e2f-4a3b-9c4d-5e6f7a8b9c0d')
  const agentCaller: OrchestrationSessionCaller = {
    address: formatOrcaSessionAddress(sender),
    terminalHandle: null,
    paneKey: null,
    orcaSessionId: sender,
    sessionId: sender,
    workspaceId: 'workspace-test'
  }
  const send = (
    requestId: string,
    text: string,
    orchestrationCaller?: OrchestrationSessionCaller
  ) =>
    sendToAgentConversation(
      {
        runtime,
        orchestrationCaller,
        orchestrationMutation: {
          callerFingerprint: db.getOrCreateLocalMutationCallerFingerprint(),
          requestId,
          method: 'agent.send',
          payloadHash: text
        },
        checkpointMutationReceipt: () => undefined,
        recordMutationReceipt: () => undefined
      },
      { id: `orca_session_id:${CHAT}`, text }
    )

  // Queued sends leave no submission row to read, so the chat host's inputs are the check.
  const admitted: { from: unknown; personsMessage: unknown }[] = []
  const realSend = current.host.send
  vi.spyOn(current.host, 'send').mockImplementation((caller, params) => {
    admitted.push({ from: params.body.from, personsMessage: params.personsMessage })
    return realSend(caller, params)
  })

  const agentResult = await send('11111111-1111-4111-8111-111111111111', 'Approved.', agentCaller)
  const personResult = await send('22222222-2222-4222-8222-222222222222', 'hello')

  expect([agentResult.status, personResult.status]).toEqual(['accepted', 'accepted'])
  const [agentSend, personSend] = admitted
  expect(agentSend?.from).toMatchObject({
    kind: 'agent',
    senders: [{ party: { orcaSessionId: sender } }]
  })
  expect(agentSend?.personsMessage).toBeUndefined()
  expect(personSend).toEqual({ from: undefined, personsMessage: true })
})
