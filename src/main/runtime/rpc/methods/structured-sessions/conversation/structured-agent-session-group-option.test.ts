import { expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { BotGroupStore } from '../../../../../bots/bot-group-store'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  call,
  clearStructuredHostStub,
  hostCalls,
  installStructuredHostStub
} from '../protocol/structured-agent-session-rpc.test-fixture'
import {
  envelope,
  STRUCTURED_CLIENT
} from '../protocol/structured-agent-session-rpc-client.test-fixture'

it('rejects model options for an old provider session and accepts them after the provider matches', async () => {
  const sessionId = 'bot-group-member-00000000-0000-4000-8000-000000000003'
  const db = new OrchestrationDb(':memory:')
  installStructuredHostStub()
  try {
    const host = getStructuredAgentSessionHost()!
    let provider = 'claude'
    Object.defineProperty(host.deps.store, 'getConversation', { value: () => ({ provider }) })
    vi.mocked(host.sessionAgent).mockReturnValue('claude')
    new BotGroupStore(db).put({
      id: 'room',
      name: 'Room',
      hostId: 'local',
      revision: 1,
      folder: '/room',
      folderWorkspaceId: 'folder:room',
      createdAt: 0,
      members: [{ botId: 'bot', sessionId }],
      replyMode: { kind: 'all' }
    })
    const overrides = {
      getOrchestrationDb: () => db,
      bots: { list: () => [{ id: 'bot', agent: 'codex' }] }
    }
    const params = { envelope: envelope({ sessionId }), key: 'model', value: 'gpt-model' }
    const denied = await call('agentSession.setOption', params, STRUCTURED_CLIENT, overrides)
    expect(denied).toHaveProperty('error')
    expect(hostCalls.setOption).not.toHaveBeenCalled()
    provider = 'codex'
    vi.mocked(host.sessionAgent).mockReturnValue('codex')
    const accepted = await call('agentSession.setOption', params, STRUCTURED_CLIENT, overrides)
    expect(accepted).not.toHaveProperty('error')
    expect(hostCalls.setOption).toHaveBeenCalledTimes(1)
  } finally {
    clearStructuredHostStub()
    db.close()
  }
})
