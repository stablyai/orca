import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { AgentSessionContextUsage } from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_THREAD
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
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
  directory = mkdtempSync(join(tmpdir(), 'orca-agent-context-'))
  const current = await createQueuedMessageTestRig({ sessionId: CHAT })
  rig = current
  setStructuredAgentSessionHost(current.host)
  const state = h.setup(false, null, join(directory, 'orchestration.sqlite'))
  vi.spyOn(state.runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  const dispatcher = new RpcDispatcher({
    runtime: state.runtime,
    methods: AGENT_CONVERSATION_METHODS
  })
  let rpc = 0
  const context = (id: string) =>
    dispatcher.dispatch({
      id: `rpc-${++rpc}`,
      authToken: 'test-token',
      method: 'agent.context',
      params: { id }
    })
  return { rig: current, context }
}

/** A finished turn carrying the context facts its provider measured. */
async function writeTurnUsage(
  current: QueuedMessageTestRig,
  turnId: string,
  contextUsage: AgentSessionContextUsage
): Promise<void> {
  current.providerEvents().appendLifecycleBatch!(
    `${turnId}:completed`,
    [
      {
        kind: 'item',
        identity: { provider: 'codex', threadId: HOST_TEST_THREAD, turnId, ordinal: 0 },
        body: {
          kind: 'turn',
          turnId,
          userItemId: agentJournalSubmissionKey(`message-${turnId}`),
          state: 'completed',
          startedAt: HOST_TEST_NOW,
          completedAt: HOST_TEST_NOW + 1,
          contextUsage
        },
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    ],
    { lifecycle: true }
  )
  await current.host.flushStreamedEvents(CHAT)
}

it("reads the chat's newest recorded context usage from its history", async () => {
  const { rig: current, context } = await start()
  await writeTurnUsage(current, 'turn-1', {
    window: { tokens: 1_000_000, capturedAt: HOST_TEST_NOW },
    used: {
      kind: 'estimate',
      usage: {
        inputTokens: 1_200,
        cacheCreationInputTokens: 3_800,
        cacheReadInputTokens: 395_000,
        outputTokens: 900
      },
      capturedAt: HOST_TEST_NOW + 1
    }
  })

  const response = await context(`orca_session_id:${CHAT}`)

  expect(response).toMatchObject({
    ok: true,
    result: {
      orcaSessionId: CHAT,
      agent: 'codex',
      contextTokens: 400_000,
      windowTokens: 1_000_000,
      percentage: 40,
      source: 'estimate',
      measuredAt: HOST_TEST_NOW + 1
    }
  })
})

it('refuses a chat that has not recorded any usage yet', async () => {
  const { context } = await start()

  const response = await context(`orca_session_id:${CHAT}`)

  expect(response).toMatchObject({ ok: false, error: { code: 'agent_no_context' } })
})

it('refuses an ID that names no agent on this host', async () => {
  const { context } = await start()
  vi.spyOn(agentHookServer, 'isTerminalAgentId').mockResolvedValue(false)
  vi.spyOn(agentHookServer, 'terminalAgentIdsOfProviderSession').mockResolvedValue([])

  const response = await context(
    `orca_session_id:${testOrcaSessionId('0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d')}`
  )

  expect(response).toMatchObject({ ok: false, error: { code: 'agent_unknown' } })
})
