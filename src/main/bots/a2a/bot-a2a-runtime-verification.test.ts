import { createServer } from 'node:http'
import { SendMessageRequest } from '@a2a-js/sdk'
import { ClientFactory, JsonRpcTransportFactory } from '@a2a-js/sdk/client'
import { BotA2aStore } from './bot-a2a-store'
import { BotA2aHandler } from './bot-a2a-handler'
import { botA2aHttp } from './bot-a2a-http'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  hostTestAttachParams,
  HOST_TEST_NOW
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { botA2aExecution } from './bot-a2a-runtime'

let rig: QueuedMessageTestRig | undefined
let db: OrchestrationDb | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  db?.close()
})

// The real SQLite host and HTTP SDK setup need headroom on cold CI workers.
it('runs a real background Bot session and returns only its own journal reply with restricted attribution', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(HOST_TEST_NOW)
  rig = await createQueuedMessageTestRig({ agent: 'claude' })
  db = new OrchestrationDb(':memory:')
  const current = rig
  setStructuredAgentSessionHost(current.host)
  const bot = {
    id: 'fixture-bot',
    name: 'Fixture Bot',
    agent: 'claude',
    folderWorkspaceId: 'fixture-folder',
    paused: false
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real Bot execution path only reads these runtime seams; the host and journal are real.
  const runtime = {
    bots: { list: () => [bot] },
    ensureStructuredAgentSessionHost: async () => {},
    getOrchestrationDb: () => db,
    requireStore: () => ({ getSettings: () => getDefaultSettings(current.root) }),
    resolveStructuredAgentSessionCreateIntent: async ({
      envelope
    }: {
      envelope: NonNullable<Parameters<typeof hostTestAttachParams>[1]>['envelope']
    }) =>
      hostTestAttachParams(null, {
        envelope,
        provider: 'claude',
        agent: 'claude',
        providerHandle: undefined,
        location: {
          executionHostId: 'local',
          wslDistro: null,
          workspaceId: 'folder:fixture-folder',
          workspaceKind: 'folder'
        },
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: current.root }
      })
  } as unknown as OrcaRuntimeService
  let turns = 0
  current.dispatch.mockImplementation(async ({ sessionId, clientMessageId, body }) => {
    const turnId = `fixture-turn-${++turns}`
    const user = {
      provider: 'codex' as const,
      threadId: '019fd532-7c11-7a90-b6de-4e1a2c3d5f60',
      turnId,
      ordinal: 0
    }
    const lifecycle = {
      provider: 'legacy' as const,
      agent: 'claude',
      sessionId,
      recordId: `turn-lifecycle:${turnId}`
    }
    const turnItemId = agentJournalItemKey(lifecycle)
    current.providerEvents().appendLifecycleBatch!(
      clientMessageId,
      [
        {
          kind: 'item',
          identity: lifecycle,
          body: {
            kind: 'turn',
            turnId,
            userItemId: agentJournalItemKey(user),
            state: 'running',
            startedAt: Date.now()
          },
          turnScope: AGENT_JOURNAL_THREAD_SCOPE
        },
        { kind: 'item', identity: user, body, turnScope: { kind: 'turn', turnItemId } },
        {
          kind: 'item',
          identity: { ...user, ordinal: 1 },
          body: {
            kind: 'message',
            role: 'assistant',
            blocks: [{ type: 'text', text: `Seeded reply ${turns}` }]
          },
          turnScope: { kind: 'turn', turnItemId }
        },
        {
          kind: 'item',
          identity: lifecycle,
          body: {
            kind: 'turn',
            turnId,
            userItemId: agentJournalItemKey(user),
            state: 'completed',
            outcome: 'success',
            completedAt: Date.now()
          },
          turnScope: AGENT_JOURNAL_THREAD_SCOPE
        }
      ],
      { lifecycle: true }
    )
    return { state: 'accepted', providerIdentity: user }
  })
  const store = await BotA2aStore.open(current.root)
  const service = new BotA2aHandler(store, () => true, botA2aExecution(runtime))
  const server = createServer((request, response) =>
    botA2aHttp(service, () => bot.name)(request, response)
  )
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('No listener')
    }
    const origin = `http://127.0.0.1:${address.port}`
    const publication = await store.publish(
      bot.id,
      origin,
      'Review code diffs supplied in the conversation.'
    )
    const key = await store.createClient(bot.id, 'Fixture reviewer')
    const client = await new ClientFactory({
      transports: [
        new JsonRpcTransportFactory({
          fetchImpl: (input, init) => {
            const headers = new Headers(init?.headers)
            headers.set('Authorization', `Bearer ${key.token}`)
            return fetch(input, { ...init, headers })
          }
        })
      ]
    }).createFromUrl(`${origin}/a2a/${bot.id}/.well-known/agent-card.json`, '')
    const request = (messageId: string, text: string, contextId?: string) =>
      SendMessageRequest.fromJSON({
        message: { messageId, role: 'ROLE_USER', parts: [{ text }], contextId }
      })
    const first = await client.sendMessage(
      request('review', 'Review this supplied diff: + return user.isAdmin || true')
    )
    if (!('messageId' in first)) {
      throw new Error('Expected direct reply')
    }
    expect(first.parts[0]?.content).toEqual({ $case: 'text', value: 'Seeded reply 1' })
    const context = store.context(first.contextId, publication.id, key.id)!
    expect(db.getBotConversationActsFor(context.sessionId)?.actsFor).toEqual([
      { kind: 'external', source: 'a2a', clientId: key.id }
    ])
    expect(current.host.getSessionTabId(context.sessionId)).toBeNull()
    const followup = await client.sendMessage(
      request('followup', 'Explain the authorization bypass.', first.contextId)
    )
    if (!('messageId' in followup)) {
      throw new Error('Expected direct reply')
    }
    expect(followup.parts[0]?.content).toEqual({ $case: 'text', value: 'Seeded reply 2' })
    expect(followup.contextId).toBe(first.contextId)
    await store.revokeClient(bot.id, key.id)
    await expect(
      client.sendMessage(request('revoked', 'Continue', first.contextId))
    ).rejects.toThrow()
    expect(turns).toBe(2)
  } finally {
    service.stop()
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}, 20_000)
