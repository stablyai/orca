import { expect, it, onTestFinished } from 'vitest'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  hostTestOperationId,
  HOST_TEST_NOW,
  HOST_TEST_LOCATION
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { makeTestBot } from './bot.test-fixture'
import { room, setup } from './bot-group-recovery.test-fixture'
import { syncBotLaunchOptions } from './bot-launch-sync'
import { createBotDefaultTargetResolver } from './bot-provider-switch-sync'

async function existingMember(effort = 'medium') {
  const group = room()
  const { sessionId, botId } = group.members[0]
  const initial = makeTestBot({
    id: botId,
    name: 'Scout',
    agent: 'claude',
    chatSessionId: 'owner-home',
    chatAgent: 'claude',
    launch: { model: 'claude-opus-4-6', options: { effort: 'medium' } }
  })
  let saved = initial
  const { groups, store } = setup({
    bots: { assertEnabled() {}, enabled: () => true, list: () => [saved] },
    ensureStructuredAgentSessionHost: async () => {},
    requireStore: () => ({ getSettings: () => ({}) }),
    updateFolderWorkspace: async () => {}
  })
  store.put(group)
  const wiring = {
    botOfRecord: () => saved,
    getSettings: () => ({}),
    groupMemberBotId: (id: string) => store.memberOf(id)?.member.botId
  }
  const launches: { agent: string; options?: Readonly<Record<string, string>> }[] = []
  const rig = await createQueuedMessageTestRig({
    wrapAdapter: (adapter) => ({
      ...adapter,
      acquire: async (input) => {
        launches.push({ agent: input.identity.agent, options: input.options })
        return adapter.acquire(input)
      }
    }),
    agent: 'claude',
    sessionId,
    restartable: true,
    location: {
      ...HOST_TEST_LOCATION,
      workspaceId: folderWorkspaceKey(saved.folderWorkspaceId),
      workspaceKind: 'folder'
    },
    attach: { options: { model: 'claude-opus-4-6', effort } },
    probeOwner: async () => ({ outcome: 'pid-absent' }),
    hostDeps: {
      resolveSwitchAccountHome: async (agent) =>
        agent === 'codex'
          ? { variable: 'CODEX_HOME', path: '/fixture/codex' }
          : { variable: 'CLAUDE_CONFIG_DIR', path: '/fixture/claude' },
      resolveDefaultTargetSelection: createBotDefaultTargetResolver(wiring)
    }
  })
  setStructuredAgentSessionHost(rig.host)
  onTestFinished(async () => {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  })
  const enqueue = async (text: string) => {
    const sent = await groups.send({
      groupId: group.id,
      messageId: hostTestOperationId(),
      text,
      revision: group.revision,
      followUps: 'queue'
    })
    return sent.turns[0].operationId
  }
  const post = async (text: string) => {
    const id = await enqueue(text)
    await eventually(() =>
      expect(rig.dispatch.mock.calls.some(([call]) => call.clientMessageId === id)).toBe(true)
    )
    return id
  }
  const change = async (sync: boolean) => {
    saved = {
      ...initial,
      agent: 'codex',
      launch: { model: 'gpt-5.4', options: { effort: 'high' } }
    }
    if (sync) {
      await syncBotLaunchOptions(groups.runtime, botId, saved, initial, {
        via: 'settings',
        at: HOST_TEST_NOW
      })
    }
  }
  const saveClaude = async (model: string, effort: string) => {
    const prior = saved
    saved = { ...initial, launch: { model, options: { effort } } }
    await syncBotLaunchOptions(groups.runtime, botId, saved, prior, {
      via: 'settings',
      at: HOST_TEST_NOW + 1
    })
  }
  return { rig, sessionId, post, enqueue, change, saveClaude, launches }
}

it.each([true, false])(
  'dispatches the first independent room turn to the saved agent (sync at edit: %s)',
  async (sync) => {
    const { rig, sessionId, post, change, launches } = await existingMember()
    const first = await post('Earlier message')
    await rig.settleAccepted(first, 'first')
    await change(sync)
    await rig.host.close(sessionId, 'evict')
    await rig.crashRestartHostFromDisk()
    setStructuredAgentSessionHost(rig.host)
    await rig.host.history({ sessionId, direction: 'tail' })
    await eventually(() =>
      expect(rig.host.readStatusSummary(sessionId)).toMatchObject({
        agent: 'claude',
        stagedTargetSelection: { agent: 'codex', options: { model: 'gpt-5.4', effort: 'high' } }
      })
    )
    await post('After the edit')
    expect(launches.at(-1)).toMatchObject({
      agent: 'codex',
      options: { model: 'gpt-5.4', effort: 'high' }
    })
    expect(rig.store.getRecord(sessionId)).toMatchObject({
      provider: 'codex',
      options: { model: 'gpt-5.4', effort: 'high' }
    })
    expect(await rig.journal().reads.operationSent(first)).toBe(true)
  }
)

it.each([
  ['medium', 'claude-sonnet-4-6', 'low'],
  ['high', 'claude-opus-4-6', 'high']
])(
  'returns to the original agent before the next post with room effort %s',
  async (effort, model, expectedEffort) => {
    const { rig, sessionId, post, change, saveClaude, launches } = await existingMember(effort)
    const first = await post('Earlier message')
    await rig.settleAccepted(first, 'first')
    await rig.host.close(sessionId, 'evict')
    await change(true)
    await rig.crashRestartHostFromDisk()
    setStructuredAgentSessionHost(rig.host)
    await saveClaude('claude-sonnet-4-6', 'low')
    await post('After two edits')
    expect(launches.at(-1)).toMatchObject({
      agent: 'claude',
      options: { model, effort: expectedEffort }
    })
    expect(rig.store.getRecord(sessionId)?.stagedTargetSelection).toBeUndefined()
  }
)

it('applies the latest inherited settings when a group member finishes starting', async () => {
  const { rig, sessionId, enqueue, saveClaude } = await existingMember()
  await rig.host.close(sessionId, 'evict')
  const release = rig.holdNextStart()
  const starts = rig.starts.mock.calls.length
  try {
    await enqueue('Start after eviction')
    await eventually(() => expect(rig.starts.mock.calls.length).toBeGreaterThan(starts))
    await saveClaude('claude-opus-4-6', 'high')
    await saveClaude('claude-sonnet-4-6', 'low')
  } finally {
    release()
  }
  await eventually(() =>
    expect(rig.store.getRecord(sessionId)?.options).toMatchObject({
      model: 'claude-sonnet-4-6',
      effort: 'low'
    })
  )
})

it.each([true, false])(
  'keeps the active turn on its agent (queued before edit: %s)',
  async (queuedBefore) => {
    const { rig, sessionId, post, enqueue, change, launches } = await existingMember()
    const first = await post('Still working')
    if (!queuedBefore) {
      await change(true)
    }
    const next = await enqueue('Next request')
    await eventually(async () => expect(await rig.journal().queuedMessages.get(next)).toBeTruthy())
    if (queuedBefore) {
      await change(true)
    }
    expect(rig.store.getRecord(sessionId)?.provider).toBe('claude')
    await rig.settleAccepted(first, 'first')
    await eventually(() => expect(rig.dispatch.mock.calls).toHaveLength(2))
    expect(rig.dispatch.mock.calls[1][0].clientMessageId).toBe(await rig.handoffId(next))
    expect(launches.at(-1)?.agent).toBe('codex')
  }
)

it('keeps an explicit chat agent picked before the room has history', async () => {
  const { rig, sessionId, post, launches } = await existingMember()
  const first = rig.send('Use this provider here', undefined, {
    targetSelection: { agent: 'codex' }
  })
  expect((await first.result).ok).toBe(true)
  await eventually(() => expect(rig.dispatch.mock.calls).toHaveLength(1))
  expect(rig.store.getRecord(sessionId)?.provider).toBe('codex')
  await rig.settleAccepted(first.id, 'first')
  await post('Keep the local choice')
  expect(launches.at(-1)?.agent).toBe('codex')
})

it.each([true, false])(
  'keeps a dismissed group switch after restarting (sync at edit: %s)',
  async (sync) => {
    const { rig, sessionId, post, change } = await existingMember()
    await change(sync)
    const canceled = await rig.host.mutations.setTargetSelection(QUEUED_RIG_CALLER, {
      envelope: {
        ...rig.envelope(
          { targetSelection: null },
          'agentSession.setTargetSelection',
          hostTestOperationId()
        ),
        expectedRuntimeFence: rig.store.getConversation(sessionId)!.currentFence
      },
      targetSelection: null
    })
    expect(canceled.ok).toBe(true)
    expect(rig.store.getRecord(sessionId)?.defaultSwitchDismissedAt).toBeDefined()
    await rig.host.close(sessionId, 'evict')
    await rig.crashRestartHostFromDisk()
    setStructuredAgentSessionHost(rig.host)
    await post('After restart')
    expect(rig.store.getRecord(sessionId)?.provider).toBe('claude')
  }
)
