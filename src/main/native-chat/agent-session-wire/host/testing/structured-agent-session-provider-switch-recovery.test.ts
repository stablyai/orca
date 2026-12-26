import { afterEach, describe, expect, it, vi } from 'vitest'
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
    await current.host.mutations.settleLateDispatch(receipt)
    await waitForIdleLoop(current)

    const releaseStart = current.holdNextStart()
    const dispatchBefore = current.dispatch.mock.calls.length
    const message = current.send('Continue the prior work', undefined, {
      fence: currentFence(current),
      targetSelection: { agent: 'claude' }
    })
    expect(await message.result).toMatchObject({ ok: true })
    await eventually(() => expect(current.store.getRecord(SESSION)?.provider).toBe('claude'))
    await current.host.mutations.settleLateDispatch(receipt)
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

    const staleOption = await current.host.mutations.setOption(QUEUED_RIG_CALLER, {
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
    const codexOptions = await current.host.mutations.readOptions(SESSION)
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
})
