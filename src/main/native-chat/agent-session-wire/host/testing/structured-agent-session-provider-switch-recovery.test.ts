import { afterEach, describe, expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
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

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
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
  options?: Record<string, string>
) {
  const fields = { agent, ...(options && Object.keys(options).length > 0 ? { options } : {}) }
  return current.host.mutations.switchProvider(QUEUED_RIG_CALLER, {
    envelope: {
      ...current.envelope(fields, 'agentSession.switchProvider', hostTestOperationId()),
      expectedRuntimeFence: currentFence(current)
    },
    agent,
    accountHome: agent === 'claude' ? claudeHome : codexHome,
    ...(options ? { options } : {})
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

function dispatchedText(call: Parameters<QueuedMessageTestRig['dispatch']>): string {
  return call[0].body.blocks
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
}

describe('in-chat harness switching recovery & boundary guards', () => {
  it('preserves the new handoff when an already-accepted pre-switch receipt repeats', async () => {
    const current = await createQueuedMessageTestRig({ agent: 'codex', restartable: true })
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
})
