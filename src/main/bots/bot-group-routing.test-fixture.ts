import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished, vi } from 'vitest'
import * as z from 'zod'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  BotGroupMessageSchema,
  BotGroupSchema,
  type BotGroup
} from '../../shared/bots/bot-group-schema'
import type { BotGroupAutoRoutingConfig } from '../../shared/bots/bot-group'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_THREAD,
  HOST_TEST_LOCATION,
  hostTestAttachParams,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionDispatchInput } from '../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import type { StructuredAgentSessionEventSink } from '../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { toolFreeSession } from './bot-look-around-policy'
import { routerTestPolicy, stubRouterNativeStart } from './bot-group-router.test-fixture'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { DESKTOP_RPC_CALLER } from '../runtime/rpc/callers/rpc-caller-identity'
import { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { BOT_GROUP_METHODS } from '../runtime/rpc/methods/bot-groups'
import { runtimeBotGroups } from './bot-group-runtime'

export const ROOM = 'release'
export const ROUTER = 'bot-group-member-router'
export const WRITER = 'bot-group-member-writer'
export const SCOUT = 'bot-group-member-scout'
export const ROUTE_CONFIG = {
  topicClassification: true,
  recipientSelection: true,
  routerBotId: 'router'
} satisfies BotGroupAutoRoutingConfig
const MEMBERS = [
  { id: 'router', name: 'Router', sessionId: ROUTER },
  { id: 'writer', name: 'Writer', sessionId: WRITER },
  { id: 'scout', name: 'Scout', sessionId: SCOUT }
]
export const room: BotGroup = {
  id: ROOM,
  name: 'Release',
  folder: '/work/release',
  folderWorkspaceId: 'release-folder',
  hostId: 'local',
  createdAt: 0,
  revision: 1,
  members: MEMBERS.map(({ id, sessionId }) => ({ botId: id, sessionId })),
  replyMode: { kind: 'mentions' }
}

export async function setup(
  overrides: Partial<BotGroup> = {},
  remotePorts?: object,
  writerName = 'Writer'
) {
  const dir = mkdtempSync(join(tmpdir(), 'orca-group-routing-'))
  const path = join(dir, 'groups.db')
  const paused = new Set<string>()
  const bots = () =>
    MEMBERS.map(({ id, name }) => ({
      id,
      name: id === 'writer' ? writerName : name,
      avatar: null,
      agent: 'codex',
      hostId: 'local',
      paused: paused.has(id)
    }))
  const open = () => {
    const db = new OrchestrationDb(path)
    const ports = {
      getRuntimeId: () => 'routing-test',
      getOrchestrationDb: () => db,
      bots: {
        list: bots,
        assertEnabled() {},
        enabled: () => true,
        roster: async () => [{ id: 'writer', specialty: 'Verifies release artifacts' }]
      },
      notifyBotGroupsChanged() {},
      notifyMessageArrived() {},
      ensureStructuredAgentSessionHost: async () => {},
      ...remotePorts
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This fixture supplies the runtime ports used by group RPCs and delivery.
    const runtime = ports as unknown as OrcaRuntimeService
    return {
      db,
      groups: runtimeBotGroups(runtime),
      dispatcher: new RpcDispatcher({ runtime, methods: BOT_GROUP_METHODS })
    }
  }
  let current = open()
  const events = new Map<string, StructuredAgentSessionEventSink>()
  let router: { send: StructuredAgentSessionDispatchInput; turnId: string } | undefined
  const nativeTurns = new Map<
    string,
    { send: StructuredAgentSessionDispatchInput; turnId: string }
  >()
  const routedPrompts: string[] = []
  const deliveries: StructuredAgentSessionDispatchInput[] = []
  const readOnlySession = routerTestPolicy()
  const rig = await createQueuedMessageTestRig({
    sessionId: ROUTER,
    restartable: true,
    hostDeps: {
      toolFreeSession: (sessionId) => toolFreeSession(readOnlySession(sessionId)),
      assertQueuedMessageAllowed: (sessionId, operationId) =>
        current.groups.assertQueuedMessageAllowed(sessionId, operationId)
    },
    wrapAdapter: (provider) => ({
      ...provider,
      acquire: (input) => {
        if (input.events) {
          events.set(input.identity.sessionId, input.events)
        }
        return provider.acquire(input)
      },
      dispatch: async (send) => {
        const text = send.body.blocks.find((block) => block.type === 'text')?.text ?? ''
        const turnId = randomUUID()
        if (text.startsWith('Classify this room post')) {
          routedPrompts.push(text)
          router = { send, turnId }
        } else {
          deliveries.push(send)
          nativeTurns.set(send.clientMessageId, { send, turnId })
        }
        return {
          state: 'accepted',
          providerIdentity: {
            provider: 'codex',
            threadId: HOST_TEST_THREAD,
            turnId: `input-${turnId}`,
            ordinal: 0
          }
        }
      }
    })
  })
  setStructuredAgentSessionHost(rig.host)
  onTestFinished(async () => {
    vi.useRealTimers()
    try {
      await eventually(() =>
        expect(current.groups.activeRoutes.size + current.groups.deliveries.size).toBe(0)
      )
    } finally {
      setStructuredAgentSessionHost(null)
      await rig.dispose()
      current.db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
  const attach = async (sessionId: string, workspaceId = HOST_TEST_LOCATION.workspaceId) => {
    expect(
      await rig.host.attach(
        QUEUED_RIG_CALLER,
        hostTestAttachParams(null, {
          location: { ...HOST_TEST_LOCATION, workspaceId },
          envelope: {
            sessionId,
            clientOperationId: hostTestOperationId(),
            expectedRuntimeFence: null,
            payloadFingerprint: ''
          }
        })
      )
    ).toMatchObject({ ok: true })
  }
  const routerStart = stubRouterNativeStart(attach)
  for (const sessionId of [WRITER, SCOUT]) {
    await attach(sessionId)
  }
  current.groups.store.put({ ...room, ...overrides })
  const call = (method: string, params: Record<string, unknown>) =>
    current.dispatcher.dispatch(
      { id: randomUUID(), authToken: '', method: `bots.groups.${method}`, params },
      { caller: DESKTOP_RPC_CALLER }
    )
  const ok = async (method: string, params: Record<string, unknown>) => {
    const response = await call(method, params)
    if (!response.ok) {
      throw new Error(response.error.message)
    }
    return response.result
  }
  return {
    get db() {
      return current.db
    },
    get groups() {
      return current.groups
    },
    call,
    paused,
    deliveries,
    waitForDelivery: async (id: string) => {
      await eventually(() => expect(nativeTurns.has(id)).toBe(true))
      return nativeTurns.get(id)!
    },
    routedPrompts,
    readOnlySession,
    routerStart,
    rig,
    events,
    attach,
    send: async (text: string, params: Record<string, unknown> = {}) => {
      const result = await ok('send', {
        groupId: ROOM,
        revision: current.groups.store.get(ROOM).revision,
        messageId: randomUUID(),
        text,
        ...params
      })
      return z.object({ message: BotGroupMessageSchema }).parse(result).message
    },
    topic: (id: string, text = 'Release progress', groupId = ROOM) =>
      current.groups.store.append({
        id,
        groupId,
        text,
        createdAt: 0,
        turns: [],
        author: { kind: 'owner' }
      }),
    configure: async (autoRouting: BotGroupAutoRoutingConfig) =>
      z.object({ group: BotGroupSchema }).parse(
        await ok('update', {
          groupId: ROOM,
          revision: current.groups.store.get(ROOM).revision,
          autoRouting
        })
      ).group,
    waitForRouter: async () => {
      await eventually(() => expect(router).toBeDefined())
      return router!
    },
    settle: (id: string) =>
      eventually(() => expect(current.groups.routing.get(id)?.receipt.stage).toBe('done')),
    restart: () => {
      current.db.close()
      current = open()
      current.groups.resumePending()
    }
  }
}

export async function finishRouter(
  {
    rig,
    events
  }: { rig: QueuedMessageTestRig; events: Map<string, StructuredAgentSessionEventSink> },
  { send, turnId }: { send: StructuredAgentSessionDispatchInput; turnId: string },
  text: string,
  outcome: 'success' | 'failure' = 'success'
): Promise<void> {
  const identity = { provider: 'codex' as const, threadId: HOST_TEST_THREAD, turnId, ordinal: 0 }
  const result = events.get(send.sessionId)!.appendLifecycleBatch!(
    `router-result:${turnId}`,
    [
      {
        kind: 'item',
        identity,
        body: {
          kind: 'turn',
          turnId,
          userItemId: agentJournalSubmissionKey(send.clientMessageId),
          state: 'completed',
          startedAt: HOST_TEST_NOW,
          completedAt: HOST_TEST_NOW + 1,
          outcome
        },
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      },
      {
        kind: 'item',
        identity: { ...identity, ordinal: 1 },
        body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
        turnScope: { kind: 'turn', turnItemId: agentJournalItemKey(identity) }
      }
    ],
    { lifecycle: true }
  )
  expect(result).toMatchObject({ accepted: true })
  await rig.host.flushStreamedEvents(send.sessionId)
}
