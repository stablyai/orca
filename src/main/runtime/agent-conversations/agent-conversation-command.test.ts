import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { AgentConversationCommandResult } from '../../../shared/agent-conversations/agent-conversation-contracts'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  HOST_TEST_NOW,
  HOST_TEST_THREAD
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createOrchestrationRpcHarness } from '../rpc/methods/orchestration/rpc-test-harness'
import { RpcDispatcher } from '../rpc/dispatcher'
import { AGENT_CONVERSATION_METHODS } from '../rpc/methods/agent-conversations/agent-conversation-methods'

const CHAT = testOrcaSessionId('7a2d3e4f-5b6c-4d7e-8f90-a1b2c3d4e5f6')
const h = createOrchestrationRpcHarness()
let rig: QueuedMessageTestRig | undefined
let directory: string | undefined

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = undefined
  h.cleanup()
  if (directory) {
    rmSync(directory, { recursive: true, force: true })
    directory = undefined
  }
  vi.restoreAllMocks()
})

async function start() {
  directory = mkdtempSync(join(tmpdir(), 'orca-agent-clear-'))
  const current = await createQueuedMessageTestRig({ sessionId: CHAT })
  rig = current
  setStructuredAgentSessionHost(current.host)
  const state = h.setup(false, null, join(directory, 'orchestration.sqlite'))
  vi.spyOn(state.runtime.bots, 'list').mockReturnValue([])
  vi.spyOn(state.runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  const dispatcher = new RpcDispatcher({
    runtime: state.runtime,
    methods: AGENT_CONVERSATION_METHODS
  })
  const clear = async (): Promise<AgentConversationCommandResult> => {
    const response = await dispatcher.dispatch({
      id: 'rpc-clear',
      authToken: 'test-token',
      method: 'agent.clear',
      params: { id: `orca_session_id:${CHAT}` }
    })
    if (!response.ok) {
      throw new Error(`${response.error.code}: ${response.error.message}`)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: agent.clear answers this type
    return response.result as AgentConversationCommandResult
  }
  return { rig: current, clear }
}

it("clears an idle chat through its own /clear, with an envelope the chat's host accepts", async () => {
  const { rig: current, clear } = await start()
  expect(await clear()).toMatchObject({ status: 'done', command: 'clear', state: 'completed' })
  expect(current.store.getConversation(CHAT)?.conversationCommand).toMatchObject({
    command: 'clear',
    phase: 'committed'
  })
})

it('a working chat refuses the clear, and its conversation is left as it was', async () => {
  const { rig: current, clear } = await start()
  const id = await current.workingSend()
  await current.settleAccepted(id, 'turn-live')
  current.providerEvents().appendLifecycleBatch!(
    'turn-live:running',
    [
      {
        kind: 'item',
        identity: {
          provider: 'codex',
          threadId: HOST_TEST_THREAD,
          turnId: 'turn-live',
          ordinal: 0
        },
        body: {
          kind: 'turn',
          turnId: 'turn-live',
          userItemId: agentJournalSubmissionKey(id),
          state: 'running',
          startedAt: HOST_TEST_NOW
        },
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    ],
    { lifecycle: true }
  )
  await current.host.flushStreamedEvents(CHAT)
  expect(await clear()).toMatchObject({ status: 'refused', command: 'clear' })
  expect(current.store.getConversation(CHAT)?.conversationCommand).toBeUndefined()
})
