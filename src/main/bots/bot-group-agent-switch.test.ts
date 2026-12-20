import { expect, it, onTestFinished, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionTargetSelection } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_THREAD,
  hostTestAttachParams,
  hostTestOperationId
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionEventSink } from '../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { makeTestBot } from './bot.test-fixture'
import { room, setup } from './bot-group-recovery.test-fixture'
import { createBotProviderSwitchWiring } from './bot-provider-switch-sync'

const OTHER_ROOM_SESSION = 'bot-group-member-other'
const THREAD_SESSION = 'bot-group-member-thread'

/** One Claude bot seated in a room, that room's thread, and another room. */
async function seatedBot() {
  const bot: Bot = makeTestBot({
    id: 'scout',
    name: 'Scout',
    agent: 'claude',
    chatSessionId: 'owner-home',
    chatAgent: 'claude'
  })
  const { groups, store } = setup({
    bots: { assertEnabled() {}, enabled: () => true, list: () => [bot] },
    ensureStructuredAgentSessionHost: async () => {},
    requireStore: () => ({ getSettings: () => ({}) }),
    updateFolderWorkspace: async () => {}
  })
  const group = {
    ...room(),
    threads: [
      {
        id: 'thread-1',
        title: 'Thread',
        createdAt: 1,
        members: [{ botId: bot.id, sessionId: THREAD_SESSION }]
      }
    ]
  }
  store.put(group)
  store.put({ ...room('other'), members: [{ botId: bot.id, sessionId: OTHER_ROOM_SESSION }] })
  const sessionId = group.members[0].sessionId
  const setHome = vi.fn(async () => bot)
  const labels: string[] = []
  const launches: { sessionId: string; agent: string }[] = []
  const sinks = new Map<string, StructuredAgentSessionEventSink>()
  const location = {
    ...HOST_TEST_LOCATION,
    workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
    workspaceKind: 'folder' as const
  }
  const claudeHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/fixture/claude' } as const
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    sessionId,
    location,
    wrapAdapter: (adapter) => ({
      ...adapter,
      acquire: async (input) => {
        launches.push({ sessionId: input.identity.sessionId, agent: input.identity.agent })
        if (input.events) {
          sinks.set(input.identity.sessionId, input.events)
        }
        return adapter.acquire(input)
      }
    }),
    hostDeps: {
      resolveSwitchAccountHome: async (agent) =>
        agent === 'codex' ? { variable: 'CODEX_HOME', path: '/fixture/codex' } : claudeHome,
      ...createBotProviderSwitchWiring({
        botOfRecord: () => bot,
        bots: { setHome },
        getSettings: () => ({})
      })
    }
  })
  setStructuredAgentSessionHost(rig.host)
  onTestFinished(async () => {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  })
  for (const other of [OTHER_ROOM_SESSION, THREAD_SESSION]) {
    const params = hostTestAttachParams(null, {
      location,
      provider: 'claude',
      agent: 'claude',
      providerHandle: { kind: 'claude', sessionId: HOST_TEST_THREAD, leafUuid: null },
      accountHome: claudeHome,
      envelope: {
        sessionId: other,
        clientOperationId: hostTestOperationId(),
        expectedRuntimeFence: null,
        payloadFingerprint: ''
      }
    })
    expect(await rig.host.attach(QUEUED_RIG_CALLER, params)).toMatchObject({ ok: true })
  }

  return {
    rig,
    sessionId,
    setHome,
    launches,
    labels,
    async post(text: string, followUps: 'steer' | 'queue' = 'steer') {
      const sent = await groups.send({
        groupId: group.id,
        messageId: hostTestOperationId(),
        text,
        revision: group.revision,
        followUps
      })
      labels.push(sent.turns[0].agent)
      return sent.turns[0].operationId
    },
    stage(targetSelection: StructuredAgentSessionTargetSelection | null) {
      return rig.host.mutations.setTargetSelection(QUEUED_RIG_CALLER, {
        envelope: {
          ...rig.envelope(
            { targetSelection },
            'agentSession.setTargetSelection',
            hostTestOperationId()
          ),
          expectedRuntimeFence: rig.store.getConversation(sessionId)!.currentFence
        },
        targetSelection
      })
    },
    dispatched: (count: number) =>
      eventually(() => expect(rig.dispatch.mock.calls).toHaveLength(count)),
    textOf: (index: number) =>
      rig.dispatch.mock.calls[index]![0].body.blocks.flatMap((block) =>
        block.type === 'text' ? [block.text] : []
      ).join('\n'),
    async answer(operationId: string, text: string) {
      sinks
        .get(sessionId)!
        .appendItem(
          { provider: 'claude', sessionId: HOST_TEST_THREAD, uuid: 'reply-1' },
          { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
          { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
        )
      await rig.host.flushStreamedEvents(sessionId)
      await rig.settleAccepted(operationId, 'first')
    }
  }
}

it('runs the next room post on the staged agent, with the earlier conversation, in that room only', async () => {
  const seat = await seatedBot()
  const { rig, sessionId } = seat
  const first = await seat.post('Which file handles login?')
  await seat.dispatched(1)
  await seat.answer(first, 'Login lives in auth-window.ts.')
  expect((await seat.stage({ agent: 'codex' })).ok).toBe(true)
  expect(rig.store.getRecord(sessionId)?.provider).toBe('claude')

  await seat.post('Now add a test')
  await seat.dispatched(2)

  expect(seat.launches.at(-1)).toEqual({ sessionId, agent: 'codex' })
  expect(seat.textOf(1)).toContain('Which file handles login?')
  expect(seat.textOf(1)).toContain('Login lives in auth-window.ts.')
  expect(seat.textOf(1)).toContain('Now add a test')
  expect(rig.store.getRecord(sessionId)?.provider).toBe('codex')
  await seat.post('And another', 'queue')
  expect(seat.labels).toEqual(['claude', 'codex', 'codex'])
  expect(rig.store.getRecord(sessionId)?.stagedTargetSelection).toBeUndefined()
  expect(seat.setHome).not.toHaveBeenCalled()
  for (const other of [OTHER_ROOM_SESSION, THREAD_SESSION]) {
    expect(rig.store.getRecord(other)?.provider).toBe('claude')
    expect(rig.store.getRecord(other)?.stagedTargetSelection).toBeUndefined()
  }
})
