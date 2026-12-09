import { expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { createQueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import {
  hostTestAttachParams,
  hostTestOperationId,
  HOST_TEST_THREAD
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { hasUnsettledStructuredAgentSessionWrites } from '../native-chat/agent-session-wire/journal-ingress/structured-agent-session-write-failure'
import {
  EMPTY_RELAY_ATTACH,
  fakeProviderRelayChannel
} from '../provider-relay/fake-provider-relay-channel.test-fixture'
import { RelayedProviderChild } from '../provider-relay/relayed-provider-child'
import { attached, track } from '../provider-relay/provider-relay-attached-agents'
import { BotGroupRuntime, runtimeBotGroups } from './bot-group-runtime'

const replacement = vi.hoisted(() => ({
  start: async (_agent: string, _sessionId: string): Promise<void> => {}
}))
vi.mock('./bot-chat-session', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  startBotSession: async (
    _runtime: unknown,
    bot: { agent: string },
    input: { sessionId: string }
  ) => {
    await replacement.start(bot.agent, input.sessionId)
    return input.sessionId
  }
}))

it('rotates and delivers after a kept relay is handed back and reattached', async () => {
  const sessionId = 'bot-group-member-00000000-0000-4000-8000-000000000014'
  const rig = await createQueuedMessageTestRig({
    sessionId,
    restartable: true,
    probeOwner: async () => ({ outcome: 'pid-absent' })
  })
  const db = new OrchestrationDb(':memory:')
  const bot = { id: 'bot', name: 'Bot', agent: 'codex', hostId: 'local', avatar: null }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these ports cover group retirement and delivery.
  const runtime = {
    getOrchestrationDb: () => db,
    getExistingOrchestrationDb: () => db,
    ensureStructuredAgentSessionHost: async () => {},
    bots: { assertEnabled: () => {}, enabled: () => true, list: () => [bot] },
    notifyBotGroupsChanged: () => {},
    captureStructuredAgentSessionPresentation: () => null,
    chatTabPersonOf: () => 'no-one',
    chatTabPeople: () => [],
    closeChatTabs: async () => ({ hostList: false })
  } as unknown as OrcaRuntimeService
  replacement.start = async (_agent, id) => {
    const result = await rig.host.attach(
      { callerKey: 'client-1' },
      hostTestAttachParams(null, {
        envelope: {
          sessionId: id,
          clientOperationId: hostTestOperationId(),
          expectedRuntimeFence: null,
          payloadFingerprint: ''
        },
        provider: 'claude',
        agent: 'claude',
        providerHandle: { kind: 'claude', sessionId: HOST_TEST_THREAD, leafUuid: null },
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' }
      })
    )
    expect(result.ok).toBe(true)
  }
  const attachRelay = async () => {
    const channel = fakeProviderRelayChannel({ attach: async () => EMPTY_RELAY_ATTACH })
    const child = new RelayedProviderChild({
      channel: channel.channel,
      relayId: 'relay',
      pid: 42,
      policy: () => ({ idleStopMs: null, markers: [] })
    })
    await child.start(0)
    track(sessionId, child, { agent: 'claude', markers: [] })
    return child
  }
  setStructuredAgentSessionHost(rig.host)
  try {
    const groups = runtimeBotGroups(runtime)
    groups.store.put({
      id: 'room',
      name: 'Room',
      hostId: 'local',
      revision: 1,
      folder: '/room',
      folderWorkspaceId: 'folder:room',
      createdAt: 0,
      members: [{ botId: bot.id, sessionId, agent: 'codex' }],
      replyMode: { kind: 'all' }
    })
    const firstSend = await rig.workingSend()
    await rig.settleAccepted(firstSend, 'first')
    const first = await attachRelay()
    await expect(hasUnsettledStructuredAgentSessionWrites(rig.root, sessionId)).resolves.toBe(true)
    await rig.restartHostProcess()
    expect(first.handedOff).toBe(true)
    await expect(hasUnsettledStructuredAgentSessionWrites(rig.root, sessionId)).resolves.toBe(false)
    await rig.crashRestartHostFromDisk()
    setStructuredAgentSessionHost(rig.host)
    const second = await attachRelay()
    await rig.workingSend({ fence: rig.store.getRecord(sessionId)!.lease.runtimeFence })
    expect(second.handedOff).toBe(false)
    bot.agent = 'claude'
    const restarted = new BotGroupRuntime(runtime)
    const sent = await restarted.send({
      groupId: 'room',
      revision: 1,
      messageId: '8c270fcc-830a-44ce-b641-22758c3ba095',
      text: 'After relay restart'
    })
    expect(sent.turns[0].agent).toBe('claude')
    expect(sent.turns[0].sessionId).not.toBe(sessionId)
    await vi.waitFor(
      () =>
        expect(
          rig.dispatch.mock.calls.some(([input]) => input.sessionId === sent.turns[0].sessionId)
        ).toBe(true),
      { timeout: 10_000 }
    )
    await rig.host.settleLateDispatch({
      sessionId: sent.turns[0].sessionId,
      clientMessageId: sent.turns[0].operationId,
      providerIdentity: {
        provider: 'claude',
        sessionId: HOST_TEST_THREAD,
        uuid: 'new-provider-turn'
      }
    })
    await vi.waitFor(() => expect(restarted.deliveries.size).toBe(0), { timeout: 10_000 })
  } finally {
    attached.delete(sessionId)
    setStructuredAgentSessionHost(null)
    await rig.dispose()
    db.close()
  }
})
