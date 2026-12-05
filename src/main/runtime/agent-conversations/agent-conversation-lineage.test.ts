import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { AgentSessionRecordStore } from '../agent-session/records/agent-session-record-store'
import {
  closeTestAgentSessionDatabase,
  openTestAgentSessionDatabase
} from '../agent-session/records/agent-session-record-store-test-harness'
import { OrcaRuntimeService } from '../orca-runtime'
import { RpcDispatcher } from '../rpc/dispatcher'
import { AGENT_CONVERSATION_METHODS } from '../rpc/methods/agent-conversations/agent-conversation-methods'

it('keeps the current session of a cleared chat addressable after its tab is closed', async () => {
  const rootSessionId = '5807a696-04c0-4f11-82e6-8ade28793ee6'
  const successorId = '76b2f90d-1863-46c3-b421-b4e670bdc148'
  const root = agentSessionRecordFixture({
    sessionId: rootSessionId,
    conversationCommand: {
      command: 'clear',
      phase: 'committed',
      state: 'completed',
      replacementSessionId: successorId,
      operationId: 'clear-operation',
      callerKey: 'test'
    }
  })
  const profile = await mkdtemp(join(tmpdir(), 'orca-agent-lineage-'))
  try {
    const store = AgentSessionRecordStore.open({
      journalDatabase: await openTestAgentSessionDatabase(profile),
      records: {
        records: new Map([
          [rootSessionId, root],
          [successorId, agentSessionRecordFixture({ sessionId: successorId })]
        ]),
        operations: new Map(),
        retiredClaimKeys: [],
        unreadableRecords: new Map(),
        sessionTabs: null,
        clearPredecessors: new Map([[successorId, new Set([rootSessionId])]])
      },
      hostId: 'local',
      legacySessionTabIds: [],
      teammateHomeBots: () => []
    })
    const runtime = new OrcaRuntimeService(null)
    vi.spyOn(runtime, 'openAgentSessionRecordStore').mockResolvedValue(store)
    const dispatcher = new RpcDispatcher({ runtime, methods: AGENT_CONVERSATION_METHODS })
    const response = await dispatcher.dispatch({
      id: 'show-closed-chat',
      authToken: 'fixture',
      method: 'agent.show',
      params: { id: `orca_session_id:${rootSessionId}` }
    })
    expect(response).toMatchObject({
      ok: true,
      result: {
        kind: 'chat',
        orcaSessionId: '5807a696-04c0-4f11-82e6-8ade28793ee6',
        currentChatSessionId: '76b2f90d-1863-46c3-b421-b4e670bdc148',
        places: []
      }
    })
  } finally {
    await closeTestAgentSessionDatabase(profile)
    await rm(profile, { recursive: true, force: true })
  }
})
