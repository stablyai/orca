import { afterEach, describe, expect, it, vi } from 'vitest'
import { withTestAgentSessionDatabase } from '../../../../runtime/agent-session/records/agent-session-record-store-persistence.test-fixture'
import { isPersistedAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  decodePersistedAgentSessionRecord,
  encodeAgentSessionRecord
} from '../../../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { QUEUED_MESSAGE_PAUSED_SEND_FAILED } from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../../shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import { getAgentSessionOptionCatalog } from '../../../../../shared/agent-session/options/agent-session-option-catalog'
import {
  applyStructuredAgentSessionOptions,
  createStructuredAgentSessionOptionState
} from '../../../../../shared/agent-session/options/structured-agent-session-options'
import { structuredAgentSessionOptionSnapshot } from '../../../../../shared/agent-session/options/view/structured-agent-session-option-snapshot'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

const release = vi.hoisted(() => ({ on: true }))
vi.mock(
  '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => release.on })
)

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  release.on = true
  await rig?.dispose()
  rig = undefined
})

const claudeHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const
const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const

function currentFence(current: QueuedMessageTestRig): number {
  return current.store.getConversation(SESSION)!.currentFence
}

async function appendAssistantReply(
  current: QueuedMessageTestRig,
  text: string,
  turnId: string
): Promise<void> {
  current
    .providerEvents()
    .appendItem(
      { provider: 'claude', sessionId: THREAD, uuid: `${turnId}-reply` },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await current.host.flushStreamedEvents(SESSION)
}

async function waitForIdleLoop(current: QueuedMessageTestRig): Promise<void> {
  await eventually(() =>
    expect(current.host.collaboratorsForTests().conversationDelivery.loop.isRunning(SESSION)).toBe(
      false
    )
  )
}

async function listHarnessSwitchDividers(current: QueuedMessageTestRig) {
  const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
  if (!page.ok) {
    throw new Error('history refused')
  }
  return page.page.items.filter(
    (item) =>
      item.body.kind === 'status' &&
      item.body.presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
  )
}

function dispatchedText(call: Parameters<QueuedMessageTestRig['dispatch']>): string {
  return call[0].body.blocks
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
}

async function finishTurnLeavingAgentRunning(current: QueuedMessageTestRig): Promise<void> {
  const id = await current.workingSend()
  await current.settleAccepted(id, 'first')
  await waitForIdleLoop(current)
  expect(current.host.collaboratorsForTests().sessions.get(SESSION)?.child).toBeDefined()
}

describe('in-chat harness switching recovery & boundary guards', () => {
  it('holds a queued target when its account cannot resolve without switching or writing a divider', async () => {
    const current = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      hostDeps: {
        isProviderSwitchReleased: () => true,
        resolveSwitchAccountHome: async () => {
          throw new Error('not signed in')
        }
      }
    })
    rig = current

    const running = await current.workingSend()
    const failed = current.send('Use unavailable Codex', 'queue-if-active', {
      targetSelection: { agent: 'codex' }
    })
    const accepted = await failed.result
    expect(accepted).toMatchObject({ ok: true })
    if (!accepted.ok || !('queued' in accepted.value)) {
      throw new Error('expected target selection to queue')
    }
    const messageId = accepted.value.queued.messageId
    await current.settleAccepted(running, 'running')
    await eventually(async () =>
      expect(
        await current.host
          .collaboratorsForTests()
          .sessions.get(SESSION)!
          .journal.queuedMessages.get(messageId)
      ).toMatchObject({
        state: 'returned',
        targetSelection: { agent: 'codex' }
      })
    )
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(await listHarnessSwitchDividers(current)).toEqual([])
  })

  it('commits an idle target immediately before its user message', async () => {
    const current = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      hostDeps: {
        isProviderSwitchReleased: () => true,
        resolveSwitchAccountHome: async () => codexHome
      }
    })
    rig = current
    // An idle agent keeps running between turns; the pick must still move the next message.
    await finishTurnLeavingAgentRunning(current)

    const sent = current.send('Start on Codex', undefined, { targetSelection: { agent: 'codex' } })
    expect(await sent.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(2))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    expect(page.ok).toBe(true)
    if (page.ok) {
      const divider = page.page.items.findIndex(
        (item) =>
          item.body.kind === 'status' &&
          item.body.presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
      )
      const message = page.page.items.findIndex(
        (item) =>
          item.body.kind === 'message' &&
          item.body.role === 'user' &&
          item.body.blocks.some((block) => block.type === 'text' && block.text === 'Start on Codex')
      )
      expect(divider).toBeGreaterThanOrEqual(0)
      expect(message).toBeGreaterThan(divider)
    }
  })

  it('commits a queued message target at dispatch and writes its divider before the message', async () => {
    const current = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      hostDeps: {
        isProviderSwitchReleased: () => true,
        resolveSwitchAccountHome: async () => codexHome
      }
    })
    rig = current
    await finishTurnLeavingAgentRunning(current)

    const queued = current.send('Run this on Codex', 'queue-if-active', {
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    })
    expect(await queued.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(2))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(await listHarnessSwitchDividers(current)).toHaveLength(1)
  })

  it('never holds a later card that carries its own pick when an earlier pick switches', async () => {
    const current = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      hostDeps: {
        isProviderSwitchReleased: () => true,
        resolveSwitchAccountHome: async () => codexHome
      }
    })
    rig = current

    const running = await current.workingSend()
    const first = current.send('First on Codex', 'queue-if-active', {
      targetSelection: { agent: 'codex' }
    })
    expect(await first.result).toMatchObject({ ok: true })
    const second = await current.send('Second on Codex', 'queue-if-active', {
      targetSelection: { agent: 'codex' }
    }).result
    if (!second.ok || !('queued' in second.value)) {
      throw new Error('expected the second pick to queue')
    }
    const secondId = second.value.queued.messageId
    await current.settleAccepted(running, 'running')
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(2))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(
      await current.host
        .collaboratorsForTests()
        .sessions.get(SESSION)!
        .journal.queuedMessages.get(secondId)
    ).toMatchObject({ state: 'waiting', holdReason: null })
  })

  async function queuePickBehindRunningTurn(): Promise<{
    current: QueuedMessageTestRig
    running: string
    messageId: string
  }> {
    const current = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      hostDeps: {
        isProviderSwitchReleased: () => true,
        resolveSwitchAccountHome: async () => codexHome
      }
    })
    rig = current
    const running = await current.workingSend()
    const queued = await current.send('Run this on Codex', 'queue-if-active', {
      targetSelection: { agent: 'codex' }
    }).result
    if (!queued.ok || !('queued' in queued.value)) {
      throw new Error('expected the pick to queue')
    }
    return { current, running, messageId: queued.value.queued.messageId }
  }

  async function expectStillOnClaude(current: QueuedMessageTestRig): Promise<void> {
    await waitForIdleLoop(current)
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(await listHarnessSwitchDividers(current)).toEqual([])
  }

  it('leaves the chat on its agent when Stop lands between the pick and its claim', async () => {
    const { current } = await queuePickBehindRunningTurn()
    expect(await current.stop()).toMatchObject({ ok: true })
    await expectStillOnClaude(current)
  })

  it('leaves the chat on its agent when the picked card is deleted before its claim', async () => {
    const { current, running, messageId } = await queuePickBehindRunningTurn()
    expect(await current.deleteQueued(messageId)).toMatchObject({ ok: true })
    await current.settleAccepted(running, 'running')
    await expectStillOnClaude(current)
    expect(current.dispatch.mock.calls).toHaveLength(1)
  })

  it('never switches for a picked card whose claim is refused', async () => {
    const current = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      hostDeps: {
        isProviderSwitchReleased: () => true,
        resolveSwitchAccountHome: async () => codexHome,
        assertQueuedMessageAllowed: () => {
          throw new Error('not allowed')
        }
      }
    })
    rig = current
    const running = await current.workingSend()
    const queued = await current.send('Run this on Codex', 'queue-if-active', {
      targetSelection: { agent: 'codex' }
    }).result
    if (!queued.ok || !('queued' in queued.value)) {
      throw new Error('expected the pick to queue')
    }
    const { messageId } = queued.value.queued
    await current.settleAccepted(running, 'running')
    await eventually(async () =>
      expect(
        await current.host
          .collaboratorsForTests()
          .sessions.get(SESSION)!
          .journal.queuedMessages.get(messageId)
      ).toMatchObject({ holdReason: QUEUED_MESSAGE_PAUSED_SEND_FAILED })
    )
    await expectStillOnClaude(current)
  })

  it('leaves the chat on its agent after a crash between the pick and its claim', async () => {
    const { current } = await queuePickBehindRunningTurn()
    await current.crashRestartHostFromDisk()
    await expectStillOnClaude(current)
  })

  it('drops a stray target while the gate is off and sends on the current agent', async () => {
    release.on = false
    const current = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      hostDeps: { isProviderSwitchReleased: () => false }
    })
    rig = current

    const sent = current.send('Gate-off target', undefined, { targetSelection: { agent: 'codex' } })
    expect(await sent.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(await listHarnessSwitchDividers(current)).toEqual([])
  })

  it('sends a target matching the current agent without a divider', async () => {
    const current = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      hostDeps: { isProviderSwitchReleased: () => true }
    })
    rig = current

    const sent = current.send('Stay on Claude', undefined, { targetSelection: { agent: 'claude' } })
    expect(await sent.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(await listHarnessSwitchDividers(current)).toEqual([])
  })

  it('keeps an unsent target out of a running turn settlement', async () => {
    const current = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      hostDeps: { isProviderSwitchReleased: () => true }
    })
    rig = current

    const running = await current.workingSend()
    await current.settleAccepted(running, 'running')
    await waitForIdleLoop(current)
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(await listHarnessSwitchDividers(current)).toEqual([])
  })

  it('keeps legacy sends without a target on its existing dispatch path', async () => {
    const current = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      hostDeps: { isProviderSwitchReleased: () => true }
    })
    rig = current

    const sent = current.send('Old client send')
    expect(await sent.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(await listHarnessSwitchDividers(current)).toEqual([])
  })

  it('queues a steer targeting another agent and switches once the running turn ends', async () => {
    const current = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      hostDeps: {
        isProviderSwitchReleased: () => true,
        resolveSwitchAccountHome: async () => codexHome
      }
    })
    rig = current

    const runningId = await current.workingSend()
    const steered = current.send('Steer Codex', undefined, { targetSelection: { agent: 'codex' } })
    expect(await steered.result).toMatchObject({ ok: true, value: { queued: {} } })
    await eventually(async () => expect(await current.drafts()).toHaveLength(1))
    await current.settleAccepted(runningId, 'running')
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(2))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(await listHarnessSwitchDividers(current)).toHaveLength(1)
  })

  it('preserves the new handoff when an already-accepted pre-switch receipt repeats', async () => {
    const current = await createQueuedMessageTestRig({
      restartable: true,
      hostDeps: {
        isProviderSwitchReleased: () => release.on,
        resolveSwitchAccountHome: async (agent) => (agent === 'claude' ? claudeHome : codexHome)
      }
    })
    rig = current

    const firstId = await current.workingSend()
    const contextText = 'The earlier Codex turn left this context.'
    current
      .providerEvents()
      .appendItem(
        { provider: 'codex', threadId: THREAD, turnId: 'turn-old', ordinal: 1 },
        { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: contextText }] },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    await current.host.flushStreamedEvents(SESSION)
    const receipt = {
      sessionId: SESSION,
      clientMessageId: firstId,
      providerIdentity: {
        provider: 'codex' as const,
        threadId: THREAD,
        turnId: 'turn-old',
        ordinal: 0
      }
    }
    await current.host.settleLateDispatch(receipt)
    await waitForIdleLoop(current)

    const releaseStart = current.holdNextStart()
    const dispatchBefore = current.dispatch.mock.calls.length
    const message = current.send('Continue the prior work', undefined, {
      fence: currentFence(current),
      targetSelection: { agent: 'claude' }
    })
    expect(await message.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.store.getRecord(SESSION)?.provider).toBe('claude'))
    await current.host.settleLateDispatch(receipt)
    releaseStart()
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 1))
    expect(dispatchedText(current.dispatch.mock.calls[dispatchBefore]!)).toContain(contextText)
  })

  it('rejects a delayed setOption carrying the pre-switch fence and drops stale pre-switch send options even without optionsAgent', async () => {
    const current = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      hostDeps: {
        isProviderSwitchReleased: () => release.on,
        resolveSwitchAccountHome: async () => codexHome
      }
    })
    rig = current

    const preSwitchFence = currentFence(current)
    const switchSend = current.send('Switch to Codex', undefined, {
      fence: preSwitchFence,
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol', effort: 'high' } }
    })
    expect(await switchSend.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.store.getRecord(SESSION)?.provider).toBe('codex'))
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(1))
    await current.settleAccepted(current.dispatch.mock.calls[0]![0].clientMessageId, 'codex-1')
    expect(currentFence(current)).toBeGreaterThan(preSwitchFence)

    const staleOption = await current.host.setOption(QUEUED_RIG_CALLER, {
      envelope: {
        ...current.envelope(
          { key: 'model', value: 'claude-opus-4-8' },
          'agentSession.setOption',
          hostTestOperationId()
        ),
        expectedRuntimeFence: preSwitchFence
      },
      key: 'model',
      value: 'claude-opus-4-8'
    })
    expect(staleOption).toMatchObject({
      ok: false,
      refusal: { code: 'agent_session_checkpoint_stale' }
    })
    expect(current.store.getRecord(SESSION)?.options?.model).toBe('gpt-6.2-sol')

    const dispatchBefore = current.dispatch.mock.calls.length
    const staleMobileSend = current.send('Delayed phone send', undefined, {
      fence: preSwitchFence,
      carried: { model: 'claude-opus-4-8', effort: 'max' }
    })
    expect(await staleMobileSend.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 1))
    expect(current.dispatch.mock.calls[dispatchBefore]![0].executionOptions?.model).not.toBe(
      'claude-opus-4-8'
    )
  })

  it('preserves conversation handoff context even behind 300 trailing status rows', async () => {
    const current = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      hostDeps: {
        isProviderSwitchReleased: () => release.on,
        resolveSwitchAccountHome: async () => codexHome
      }
    })
    rig = current

    const firstId = await current.workingSend()
    await appendAssistantReply(current, 'History behind 300 status rows.', 'turn-300')
    await current.settleAccepted(firstId, 'one')
    for (let i = 0; i < 300; i++) {
      current
        .providerEvents()
        .appendItem(
          { provider: 'claude', sessionId: THREAD, uuid: `status-300-${i}` },
          { kind: 'status', text: `status row ${i}` },
          { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
        )
    }
    await current.host.flushStreamedEvents(SESSION)
    await waitForIdleLoop(current)

    const dispatchBefore = current.dispatch.mock.calls.length
    const next = current.send('Continue after 300 status rows', undefined, {
      fence: currentFence(current),
      targetSelection: { agent: 'codex' }
    })
    expect(await next.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 1))
    expect(dispatchedText(current.dispatch.mock.calls[dispatchBefore]!)).toContain(
      'History behind 300 status rows.'
    )
  })

  it('keeps the chat approval level across a provider switch, blocks widening, and honors compatible explicit permissionMode', async () => {
    const current = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      readOptions: async () => ({ models: [], current: {} }),
      hostDeps: {
        isProviderSwitchReleased: () => release.on,
        resolveSwitchAccountHome: async (agent) => (agent === 'codex' ? codexHome : claudeHome)
      }
    })
    rig = current

    await current.store.replaceSessionOptions({
      sessionId: SESSION,
      fence: currentFence(current),
      permissionMode: 'full-access',
      now: 1_700_000_000_000
    })
    expect(current.store.getRecord(SESSION)?.permissionMode).toBe('full-access')

    const sendTo = async (agent: 'claude' | 'codex', permissionMode?: string) => {
      const before = current.dispatch.mock.calls.length
      const res = current.send(`Switch to ${agent}`, undefined, {
        fence: currentFence(current),
        targetSelection: { agent, ...(permissionMode ? { permissionMode } : {}) }
      })
      expect(await res.result).toMatchObject({ ok: true })
      await eventually(() => expect(current.dispatch.mock.calls.length).toBe(before + 1))
      await current.settleAccepted(
        current.dispatch.mock.calls[before]![0].clientMessageId,
        `t-${before}`
      )
    }

    await sendTo('codex')
    expect(current.store.getRecord(SESSION)?.permissionMode).toBe('full-access')
    const codexCatalog = getAgentSessionOptionCatalog('codex')!
    const codexOptions = await current.host.readOptions(SESSION)
    const codexSnapshot = structuredAgentSessionOptionSnapshot(
      applyStructuredAgentSessionOptions(
        createStructuredAgentSessionOptionState('codex', codexCatalog),
        codexCatalog,
        codexOptions
      )
    )
    const permissionDescriptor = codexSnapshot.find(
      (entry) => entry.id === AGENT_CHAT_PERMISSION_MODE_OPTION_ID
    )
    expect(permissionDescriptor?.kind.type).toBe('select')
    expect(
      permissionDescriptor?.kind.type === 'select' ? permissionDescriptor.kind.currentValue : null
    ).toBe('full-access')

    // Switching back with full-access stays full-access.
    await sendTo('claude', 'full-access')
    expect(current.store.getRecord(SESSION)?.permissionMode).toBe('full-access')

    // Target selection on a send cannot escalate permission breadth above the current mode.
    await current.store.replaceSessionOptions({
      sessionId: SESSION,
      fence: currentFence(current),
      permissionMode: 'ask',
      now: 1_700_000_000_001
    })
    await sendTo('codex', 'full-access')
    expect(current.store.getRecord(SESSION)?.permissionMode).toBe('ask')

    // Compatible lower modes (auto, own) remain intact across providers.
    await current.store.replaceSessionOptions({
      sessionId: SESSION,
      fence: currentFence(current),
      permissionMode: 'auto',
      now: 1_700_000_000_002
    })
    await sendTo('claude')
    expect(current.store.getRecord(SESSION)?.permissionMode).toBe('auto')

    await current.store.replaceSessionOptions({
      sessionId: SESSION,
      fence: currentFence(current),
      permissionMode: 'own',
      now: 1_700_000_000_003
    })
    await sendTo('codex')
    expect(current.store.getRecord(SESSION)?.permissionMode).toBe('own')
  })

  it('keeps full-access when a queued card runs on the switched agent', async () => {
    const current = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      readOptions: async () => ({ models: [], current: {} }),
      hostDeps: {
        isProviderSwitchReleased: () => release.on,
        resolveSwitchAccountHome: async () => codexHome
      }
    })
    rig = current

    await current.store.replaceSessionOptions({
      sessionId: SESSION,
      fence: currentFence(current),
      permissionMode: 'full-access',
      now: 1_700_000_000_000
    })

    const runningId = await current.workingSend()
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(1))
    const dispatchBefore = current.dispatch.mock.calls.length
    const queued = current.send('Runs on Codex under full-access', 'queue-if-active', {
      fence: currentFence(current),
      targetSelection: { agent: 'codex' }
    })
    expect(await queued.result).toMatchObject({ ok: true })

    await current.settleAccepted(runningId, 'turn-full-access')
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(current.store.getRecord(SESSION)?.permissionMode).toBe('full-access')
    const codexCatalog = getAgentSessionOptionCatalog('codex')!
    const codexOptions = await current.host.readOptions(SESSION)
    const codexSnapshot = structuredAgentSessionOptionSnapshot(
      applyStructuredAgentSessionOptions(
        createStructuredAgentSessionOptionState('codex', codexCatalog),
        codexCatalog,
        codexOptions
      )
    )
    const permissionDescriptor = codexSnapshot.find(
      (entry) => entry.id === AGENT_CHAT_PERMISSION_MODE_OPTION_ID
    )
    expect(permissionDescriptor?.kind.type).toBe('select')
    expect(
      permissionDescriptor?.kind.type === 'select' ? permissionDescriptor.kind.currentValue : null
    ).toBe('full-access')
    expect(dispatchedText(current.dispatch.mock.calls[dispatchBefore]!)).toContain(
      'Runs on Codex under full-access'
    )
  })

  it('strips legacy persisted pendingProviderSwitch on decode/writeback and keeps the chat on its agent when switching is unreleased', async () => {
    const current = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      probeOwner: async () => ({ outcome: 'pid-absent' })
    })
    rig = current

    await current.workingSend()
    await appendAssistantReply(current, 'Partial output before quit.', 'turn-quit')
    const persisted = current.store.getRecord(SESSION)!
    const legacyRow = {
      ...encodeAgentSessionRecord(persisted),
      pendingProviderSwitch: {
        provider: 'codex',
        accountHome: codexHome,
        options: { model: 'gpt-6.2-sol' },
        fromProvider: 'claude',
        requestedAt: 1_700_000_000_000
      }
    }
    expect(isPersistedAgentSessionRecord(legacyRow)).toBe(true)
    const decoded = decodePersistedAgentSessionRecord(legacyRow)
    expect(decoded.normalized).toBe(true)
    expect(Object.hasOwn(decoded.record, 'pendingProviderSwitch')).toBe(false)

    // Persist the legacy row directly in SQLite before restarting from disk.
    await withTestAgentSessionDatabase(current.root, (db) => {
      db.prepare('UPDATE agent_session_records SET record_json = ? WHERE session_id = ?').run(
        JSON.stringify(legacyRow),
        SESSION
      )
    })

    release.on = false
    await current.crashRestartHostFromDisk()
    expect(Object.hasOwn(current.store.getRecord(SESSION) ?? {}, 'pendingProviderSwitch')).toBe(
      false
    )
    const dispatchBefore = current.dispatch.mock.calls.length
    const sent = current.send('Still on Claude', undefined, {
      fence: currentFence(current),
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    })
    expect(await sent.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 1))

    const record = current.store.getRecord(SESSION)
    expect(record?.provider).toBe('claude')
    expect(record?.providerSwitchedAtFence).toBeUndefined()
    expect(Object.hasOwn(record ?? {}, 'pendingProviderSwitch')).toBe(false)
    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    if (!page.ok) {
      throw new Error('history refused')
    }
    expect(
      page.page.items.some(
        (item) =>
          item.body.kind === 'status' &&
          item.body.presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
      )
    ).toBe(false)
    expect(dispatchedText(current.dispatch.mock.calls[dispatchBefore]!)).toContain(
      'Still on Claude'
    )

    const option = await current.host.setOption(QUEUED_RIG_CALLER, {
      envelope: {
        ...current.envelope(
          { key: 'model', value: 'claude-opus-4-8' },
          'agentSession.setOption',
          hostTestOperationId()
        ),
        expectedRuntimeFence: currentFence(current)
      },
      key: 'model',
      value: 'claude-opus-4-8'
    })
    expect(option).toMatchObject({ ok: true })

    // Verify SQLite writeback after decode/renewal no longer carries the retired field on disk.
    const storedJson = await withTestAgentSessionDatabase(current.root, (db) => {
      const row = db
        .prepare('SELECT record_json FROM agent_session_records WHERE session_id = ?')
        .get(SESSION)
      return row && typeof row.record_json === 'string' ? row.record_json : undefined
    })
    expect(storedJson).toBeDefined()
    expect(Object.hasOwn(JSON.parse(storedJson!), 'pendingProviderSwitch')).toBe(false)
  })
})
