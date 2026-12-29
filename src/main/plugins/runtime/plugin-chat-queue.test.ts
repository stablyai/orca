import { expect, it } from 'vitest'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { hostTestOperationId } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  CHAT,
  liveTurn
} from '../../runtime/agent-conversations/agent-conversation-send-wait-turns.test-fixture'
import type { WorkPersonSources } from '../../bots/team-share/work-person'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { ChatHostRuntime } from '../../runtime/session-tabs/chat/structured-chat-host-contract'
import { executePluginHostCall } from '../workers/host-api/plugin-host-methods'
import { bindPluginHostServices } from '../workers/host-api/plugin-host-service-bindings'
import {
  pluginQueueIdForAgent,
  readPluginChatQueue,
  watchPluginChatQueues
} from './plugin-chat-queue'

const teammate = 'acct-teammate'
const queueRuntime = (db: OrchestrationDb): ChatHostRuntime & WorkPersonSources => ({
  parts: {
    chatHost: { ensureStructuredAgentSessionHost: async () => {} },
    records: { getTerminalHandleForPaneKey: () => null },
    orchestration: {
      getOrchestrationDb: () => db,
      getExistingOrchestrationDb: () => db
    },
    bots: {
      records: {
        list: () => [
          {
            shares: [
              {
                kind: 'account',
                shareId: 'share',
                accountId: teammate,
                email: 'teammate@example.com',
                addedAt: 1
              }
            ]
          }
        ]
      }
    }
  },
  listAutomationRuns: () => [],
  showAutomation: () => {
    throw new Error('gone')
  }
})

it('reveals a queue address only for the matching tab to an opted-in worker with both grants', async () => {
  const chat = await createQueuedMessageTestRig({ sessionId: CHAT })
  const db = new OrchestrationDb(':memory:')
  const runtime = queueRuntime(db)
  try {
    setStructuredAgentSessionHost(chat.host)
    await chat.store.setSessionTabVisibility(CHAT, true)
    const worktreeId = chat.store.getConversation(CHAT)!.location.workspaceId
    const row = {
      worktreeId,
      paneKey: chatPaneKey(CHAT),
      connectionId: null,
      providerSession: { id: 'provider-session' },
      state: 'working' as const,
      stateStartedAt: 1
    }
    const services = bindPluginHostServices({
      pluginsDataDir: chat.root,
      delegate: {
        resolveActiveWorktreeContext: async () => ({
          worktreeId,
          branch: 'main',
          path: chat.root,
          displayName: 'main'
        }),
        listTerminals: async () => ({ terminals: [] }),
        sendTerminal: async () => ({ accepted: false }),
        dispatchPluginNotification: async () => ({ delivered: false }),
        listAgentStatuses: () => [
          { ...row, structuredHost: 'owned' },
          { ...row, paneKey: 'terminal:leaf' }
        ],
        queueIdForAgent: (agent) => pluginQueueIdForAgent(runtime, agent)
      }
    })
    const request = {
      pluginId: 'test.queues',
      method: 'agents.list',
      params: { includeQueueIds: true },
      grantedCapabilities: ['agent:read', 'queue:read'] as const,
      surface: 'worker' as const,
      services
    }
    const hidden = { sessionId: 'provider-session' }
    const plain = await executePluginHostCall({ ...request, params: {} })
    expect(plain).toMatchObject({ ok: true, value: { agents: [hidden, hidden] } })
    const denied = await executePluginHostCall({ ...request, grantedCapabilities: ['agent:read'] })
    expect(denied).toMatchObject({ ok: false, code: 'capability_denied' })
    const panel = await executePluginHostCall({ ...request, surface: 'panel' })
    expect(panel).toMatchObject({ ok: false, code: 'not_permitted' })
    const listed = await executePluginHostCall(request)
    expect(listed).toMatchObject({
      ok: true,
      value: { agents: [{ ...hidden, orcaSessionId: CHAT }, hidden] }
    })
    expect(plain).not.toHaveProperty('value.agents.0.orcaSessionId')
    expect(plain).not.toHaveProperty('value.agents.1.orcaSessionId')
    expect(listed).not.toHaveProperty('value.agents.1.orcaSessionId')

    await expect(readPluginChatQueue(runtime, CHAT)).resolves.toMatchObject({ totalCount: 0 })
    db.botConversationActsFor.recordBotConversationActsFor(CHAT, {
      actsFor: [
        { kind: 'person', source: 'orca', userId: teammate, workspaceId: null, role: 'member' }
      ]
    })
    expect(await executePluginHostCall(request)).not.toHaveProperty('value.agents.0.orcaSessionId')
    await expect(readPluginChatQueue(runtime, CHAT)).rejects.toThrow('chat queue is unavailable')
  } finally {
    setStructuredAgentSessionHost(null)
    db.close()
    await chat.dispose()
  }
})

it('reports committed reorders without sending text and drops a read that lost access', async () => {
  let member = true
  const chat = await createQueuedMessageTestRig({
    sessionId: CHAT,
    hostDeps: { sessionMembershipCurrent: () => member }
  })
  const db = new OrchestrationDb(':memory:')
  const runtime = queueRuntime(db)
  const events: unknown[] = []
  const stop = watchPluginChatQueues(runtime, {
    wantsEvent: (name) => name === 'chat.queue.changed',
    emitEvent: (name, payload) => events.push({ name, payload })
  })
  const read = () => readPluginChatQueue(runtime, CHAT)
  try {
    setStructuredAgentSessionHost(chat.host)
    await chat.store.setSessionTabVisibility(CHAT, true)
    await liveTurn(chat, 'active')
    expect(events).toEqual([])
    const first = chat.send('one', 'queue-if-active')
    await first.result
    const second = chat.send('two', 'queue-if-active')
    await second.result
    const before = await read()
    expect(before.messages.map((message) => message.text)).toEqual(['one', 'two'])
    expect(before.messages[0].enqueuedAt).toEqual(expect.any(Number))
    events.length = 0
    const fields = { messageId: second.id, beforeMessageId: first.id }
    await chat.host.queued.queuedMessageMove(QUEUED_RIG_CALLER, {
      ...fields,
      envelope: chat.envelope(fields, 'agentSession.queuedMessageMove', hostTestOperationId())
    })
    expect(events).toEqual([{ name: 'chat.queue.changed', payload: { orcaSessionId: CHAT } }])
    expect((await read()).messages).toEqual([before.messages[1], before.messages[0]])

    const pending = read()
    member = false
    await expect(pending).rejects.toThrow()
    events.length = 0
    expect(await chat.deleteQueued(first.id)).toMatchObject({ ok: true })
    expect(events).toEqual([])
    member = true
    expect((await read()).messages).toEqual([before.messages[1]])
  } finally {
    stop()
    setStructuredAgentSessionHost(null)
    db.close()
    await chat.dispose()
  }
})
