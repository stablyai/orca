import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { QUEUED_MESSAGE_PAUSED_SEND_FAILED } from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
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

async function switchHarness(
  current: QueuedMessageTestRig,
  agent: 'claude' | 'codex',
  options?: Record<string, string>,
  permissionMode?: string
) {
  const fields = {
    agent,
    ...(options && Object.keys(options).length > 0 ? { options } : {}),
    ...(permissionMode ? { permissionMode } : {})
  }
  return current.host.mutations.switchProvider(QUEUED_RIG_CALLER, {
    envelope: {
      ...current.envelope(fields, 'agentSession.switchProvider', hostTestOperationId()),
      expectedRuntimeFence: currentFence(current)
    },
    agent,
    accountHome: agent === 'claude' ? claudeHome : codexHome,
    ...(options ? { options } : {}),
    ...(permissionMode ? { permissionMode } : {})
  })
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
        state: 'waiting',
        holdReason: QUEUED_MESSAGE_PAUSED_SEND_FAILED,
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
    expect(current.store.getRecord(SESSION)?.pendingProviderSwitch).toBeUndefined()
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

  it('steers through the running agent and ignores its target selection', async () => {
    const current = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      hostDeps: { isProviderSwitchReleased: () => true }
    })
    rig = current

    const runningId = await current.workingSend()
    const steered = current.send('Steer Claude', undefined, { targetSelection: { agent: 'codex' } })
    expect(await steered.result).toMatchObject({ ok: true })
    // This rig's agent cannot steer, so the message waits for the running turn, without its target.
    await eventually(async () => expect(await current.drafts()).toHaveLength(1))
    await current.settleAccepted(runningId, 'running')
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(2))
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(await listHarnessSwitchDividers(current)).toEqual([])
  })

  it('preserves the new handoff when an already-accepted pre-switch receipt repeats', async () => {
    const current = await createQueuedMessageTestRig({ restartable: true })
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

    expect(await switchHarness(current, 'claude')).toMatchObject({
      ok: true,
      value: { applied: 'immediate' }
    })
    await current.host.settleLateDispatch(receipt)

    const dispatchBefore = current.dispatch.mock.calls.length
    const message = current.send('Continue the prior work', undefined, {
      fence: currentFence(current)
    })
    expect(await message.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 1))
    expect(dispatchedText(current.dispatch.mock.calls[dispatchBefore]!)).toContain(contextText)
  })

  it('rejects a delayed setOption carrying the pre-switch fence and drops stale pre-switch send options even without optionsAgent', async () => {
    const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    rig = current

    const preSwitchFence = currentFence(current)
    expect(
      await switchHarness(current, 'codex', { model: 'gpt-6.2-sol', effort: 'high' })
    ).toMatchObject({ ok: true })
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
    const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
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

    expect(await switchHarness(current, 'codex')).toMatchObject({ ok: true })
    const dispatchBefore = current.dispatch.mock.calls.length
    const next = current.send('Continue after 300 status rows', undefined, {
      fence: currentFence(current)
    })
    expect(await next.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 1))
    expect(dispatchedText(current.dispatch.mock.calls[dispatchBefore]!)).toContain(
      'History behind 300 status rows.'
    )
  })

  it('heals a missing divider on reload and avoids double-injecting handoff after crash before clear', async () => {
    const current = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      probeOwner: async () => ({ outcome: 'pid-absent' })
    })
    rig = current

    const firstId = await current.workingSend()
    await appendAssistantReply(current, 'Crash recovery handoff context.', 'turn-1')
    await current.settleAccepted(firstId, 'one')
    await waitForIdleLoop(current)

    expect(await switchHarness(current, 'codex')).toMatchObject({ ok: true })
    const recAfterSwitch = current.store.getRecord(SESSION)!
    const firstDispatch = current.dispatch.mock.calls.length
    const firstCodex = current.send('First Codex turn', undefined, { fence: currentFence(current) })
    expect(await firstCodex.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(firstDispatch + 1))
    expect(dispatchedText(current.dispatch.mock.calls[firstDispatch]!)).toContain(
      'Crash recovery handoff context.'
    )
    await current.settleAccepted(firstCodex.id, 'codex-1')
    await waitForIdleLoop(current)
    // Release the resting Codex lease cleanly, then simulate a crash before divider append & handoff clear.
    await current.crashRestartHostFromDisk()
    await current.host.collaboratorsForTests().runtimeState.reconcileLeases(SESSION)
    await current.store.updateRecord(SESSION, {
      kind: 'commit-provider-switch',
      commit: {
        provider: 'codex',
        accountHome: codexHome,
        handoff: {
          ...recAfterSwitch.providerHandoff!,
          dividerItemId: 'harness-switch:healed-divider'
        },
        switchedAtPosition: recAfterSwitch.providerSwitchedAt,
        now: recAfterSwitch.updatedAt + 50
      }
    })

    await current.crashRestartHostFromDisk()
    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    expect(page.ok).toBe(true)
    const dividers = page.ok
      ? page.page.items.filter(
          (item) =>
            item.body.kind === 'status' &&
            item.body.presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
        )
      : []
    expect(dividers.filter((item) => item.itemId.includes('healed-divider'))).toHaveLength(1)

    // A second restart must not duplicate the healed divider.
    await current.crashRestartHostFromDisk()
    const pageAgain = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    expect(pageAgain.ok).toBe(true)
    const dividersAgain = pageAgain.ok
      ? pageAgain.page.items.filter(
          (item) =>
            item.body.kind === 'status' &&
            item.body.presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
        )
      : []
    expect(dividersAgain.filter((item) => item.itemId.includes('healed-divider'))).toHaveLength(1)

    const secondDispatch = current.dispatch.mock.calls.length
    const secondCodex = current.send('Second Codex turn', undefined, {
      fence: currentFence(current)
    })
    expect(await secondCodex.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(secondDispatch + 1))
    expect(dispatchedText(current.dispatch.mock.calls[secondDispatch]!)).not.toContain(
      'Crash recovery handoff context.'
    )
    expect(current.store.getRecord(SESSION)?.providerHandoff).toBeUndefined()
  })

  it('steps down full-access to ask across providers without explicit permissionMode, keeps compatible lower modes, and honors explicit permissionMode', async () => {
    const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    rig = current

    await current.store.replaceSessionOptions({
      sessionId: SESSION,
      fence: currentFence(current),
      permissionMode: 'full-access',
      now: 1_700_000_000_000
    })
    expect(current.store.getRecord(SESSION)?.permissionMode).toBe('full-access')

    // Implicit cross-provider switch must step full-access down to ask.
    expect(await switchHarness(current, 'codex')).toMatchObject({
      ok: true,
      value: { agent: 'codex', applied: 'immediate' }
    })
    expect(current.store.getRecord(SESSION)?.permissionMode).toBe('ask')
    const optionsAfterStepDown = await current.host.readOptions(SESSION)
    expect(optionsAfterStepDown.current.permissionMode).toBe('ask')

    // Explicit per-destination permissionMode is honored when intentionally passed.
    expect(await switchHarness(current, 'claude', undefined, 'full-access')).toMatchObject({
      ok: true,
      value: { agent: 'claude', applied: 'immediate' }
    })
    expect(current.store.getRecord(SESSION)?.permissionMode).toBe('full-access')

    // Compatible lower modes (auto, own) remain intact across providers.
    await current.store.replaceSessionOptions({
      sessionId: SESSION,
      fence: currentFence(current),
      permissionMode: 'auto',
      now: 1_700_000_000_001
    })
    expect(await switchHarness(current, 'codex')).toMatchObject({ ok: true })
    expect(current.store.getRecord(SESSION)?.permissionMode).toBe('auto')

    await current.store.replaceSessionOptions({
      sessionId: SESSION,
      fence: currentFence(current),
      permissionMode: 'own',
      now: 1_700_000_000_002
    })
    expect(await switchHarness(current, 'claude')).toMatchObject({ ok: true })
    expect(current.store.getRecord(SESSION)?.permissionMode).toBe('own')
  })

  it('holds queued turns paused and steps down full-access to ask when a staged switch commits', async () => {
    const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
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
    const queued = current.send('Do not auto-run on Codex under full-access', 'queue-if-active', {
      fence: currentFence(current)
    })
    expect(await queued.result).toMatchObject({ ok: true })

    expect(await switchHarness(current, 'codex')).toMatchObject({
      ok: true,
      value: { agent: 'codex', applied: 'pending' }
    })

    await current.settleAccepted(runningId, 'turn-full-access')
    await eventually(async () => {
      expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
      expect(await current.drafts()).toMatchObject([{ state: 'waiting', paused: true }])
    })

    // Permission stepped down to ask and queued turn stays paused with text preserved.
    expect(current.store.getRecord(SESSION)?.permissionMode).toBe('ask')
    expect(current.dispatch.mock.calls.length).toBe(dispatchBefore)
    const historyAfterSwitch = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    expect(historyAfterSwitch.ok).toBe(true)
    if (historyAfterSwitch.ok) {
      expect(historyAfterSwitch.page.queuedMessages).toHaveLength(1)
      expect(historyAfterSwitch.page.queuedMessages?.[0]?.paused).toBe(true)
      expect(historyAfterSwitch.page.queuedMessages?.[0]?.body.blocks).toEqual([
        { type: 'text', text: 'Do not auto-run on Codex under full-access' }
      ])
    }

    // A brand-new turn sent on the new provider runs immediately and must NOT unpause pre-switch cards.
    const manualSend = current.send('Check current branch first', undefined, {
      fence: currentFence(current)
    })
    expect(await manualSend.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 1))
    expect(dispatchedText(current.dispatch.mock.calls[dispatchBefore]!)).toContain(
      'Check current branch first'
    )
    await current.settleAccepted(manualSend.id, 'turn-codex-manual')
    expect(await current.drafts()).toMatchObject([{ state: 'waiting', paused: true }])
    expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 1)

    // Explicit Send on the paused card dispatches it onto Codex.
    const [heldDraft] = await current.drafts()
    expect(await current.sendNow(heldDraft!.messageId)).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 2))
    expect(dispatchedText(current.dispatch.mock.calls[dispatchBefore + 1]!)).toContain(
      'Do not auto-run on Codex under full-access'
    )
  })

  it('releases a provider_switch hold when deferred Send is clicked during a running turn', async () => {
    const current = await createQueuedMessageTestRig({ agent: 'claude', restartable: true })
    rig = current

    const runningId = await current.workingSend()
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(1))
    const dispatchBefore = current.dispatch.mock.calls.length
    const queued = current.send('Deferred send after provider switch', 'queue-if-active', {
      fence: currentFence(current)
    })
    expect(await queued.result).toMatchObject({ ok: true })

    expect(await switchHarness(current, 'codex')).toMatchObject({
      ok: true,
      value: { agent: 'codex', applied: 'pending' }
    })

    await current.settleAccepted(runningId, 'turn-pre-switch')
    await eventually(async () => {
      expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
      expect(await current.drafts()).toMatchObject([{ state: 'waiting', paused: true }])
    })
    const [heldDraft] = await current.drafts()

    // Start a new Codex turn and change model while running so Send must defer via steerWhenReady.
    const codexTurnId = await current.workingSend()
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 1))
    const steeringSpy = vi.spyOn(current.adapter, 'captureMessageSteeringInputs').mockReturnValue({
      kind: 'codex',
      compiler: {
        active: { model: 'default' },
        activeInput: { model: 'default' },
        defaults: { model: 'gpt-5.4-mini' },
        models: [],
        listedServiceTiers: []
      }
    })
    try {
      const deferredSend = await current.sendNow(heldDraft!.messageId)
      expect(deferredSend).toMatchObject({
        ok: true,
        value: { queued: { messageId: heldDraft!.messageId, state: 'waiting' } }
      })
      expect(await current.drafts()).toEqual([
        { messageId: heldDraft!.messageId, state: 'waiting' }
      ])
    } finally {
      steeringSpy.mockRestore()
    }

    // Once the active Codex turn finishes, the deferred card dispatches without another click.
    await current.settleAccepted(codexTurnId, 'turn-codex-active')
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 2))
    expect(dispatchedText(current.dispatch.mock.calls[dispatchBefore + 1]!)).toContain(
      'Deferred send after provider switch'
    )
  })

  it('drops a switch staged by an earlier build instead of committing it while switching is unreleased', async () => {
    const current = await createQueuedMessageTestRig({
      agent: 'claude',
      restartable: true,
      probeOwner: async () => ({ outcome: 'pid-absent' })
    })
    rig = current

    await current.workingSend()
    await appendAssistantReply(current, 'Partial output before quit.', 'turn-quit')
    expect(await switchHarness(current, 'codex', { model: 'gpt-6.2-sol' })).toMatchObject({
      ok: true,
      value: { agent: 'codex', applied: 'pending' }
    })

    release.on = false
    await current.crashRestartHostFromDisk()
    const dispatchBefore = current.dispatch.mock.calls.length
    const sent = current.send('Still on Claude', undefined, { fence: currentFence(current) })
    expect(await sent.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 1))

    const record = current.store.getRecord(SESSION)
    expect(record?.provider).toBe('claude')
    expect(record?.pendingProviderSwitch).toBeUndefined()
    expect(record?.providerSwitchedAtFence).toBeUndefined()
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
  })
})
