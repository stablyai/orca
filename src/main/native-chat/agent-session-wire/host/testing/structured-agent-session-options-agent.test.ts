import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { queuedCardTurnOptions } from '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { queueBatchCompatibility } from '../../../../../shared/agent-session/view/structured-agent-session-queue-batch'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

const gate = vi.hoisted(() => ({ released: true }))
vi.mock(
  '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => gate.released })
)

const claudeHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const
const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  gate.released = true
  vi.restoreAllMocks()
  await rig?.dispose()
  rig = undefined
})

async function createRig() {
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: {
      isProviderSwitchReleased: () => gate.released,
      resolveSwitchAccountHome: async (agent) => (agent === 'codex' ? codexHome : claudeHome)
    }
  })
  return rig
}

describe('optionsAgent on queued cards replaces providerSwitchedAt', () => {
  it('saves optionsAgent on queued cards, drops mismatched options after a switch, and keeps legacy cards working', async () => {
    const current = await createRig()
    await current.store.replaceSessionOptions({
      sessionId: SESSION,
      fence: current.store.getConversation(SESSION)!.currentFence,
      options: { model: 'claude-opus-4-8' },
      now: 1_700_000_000_000
    })
    const running = await current.workingSend()

    // Queue a Codex pick and a plain Claude follow-up while Claude is running.
    const pick = await current.send('Switch to Codex', 'queue-if-active', {
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    }).result
    const followUp = await current.send('Plain follow-up', 'queue-if-active', {
      carried: { model: 'claude-opus-4-8' },
      optionsAgent: 'claude'
    }).result
    if (!pick.ok || !('queued' in pick.value) || !followUp.ok || !('queued' in followUp.value)) {
      throw new Error('expected queued cards')
    }

    const journal = current.host.collaboratorsForTests().sessions.get(SESSION)!.journal
    const storedFollowUp = await journal.queuedMessages.get(followUp.value.queued.messageId)
    expect(storedFollowUp?.optionsAgent).toBe('claude')
    expect(storedFollowUp?.options).toMatchObject({ model: 'claude-opus-4-8' })

    const before = current.dispatch.mock.calls.length
    await current.settleAccepted(running, 'running')
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(current.dispatch.mock.calls[before]![0].executionOptions?.model).toBe('gpt-6.2-sol')

    await current.settleAccepted(current.dispatch.mock.calls[before]![0].clientMessageId, 'codex-1')
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 2))
    // Follow-up card's Claude optionsAgent does not match Codex, so Claude's model is dropped.
    expect(current.dispatch.mock.calls[before + 1]![0].executionOptions).toBeUndefined()
  })

  it('queuedCardTurnOptions and queueBatchCompatibility respect optionsAgent and legacy cards with gate on and off', () => {
    expect(
      queuedCardTurnOptions(
        { options: { model: 'claude-opus-4-8' }, optionsAgent: 'claude' },
        true,
        { provider: 'codex' }
      )
    ).toBeUndefined()
    expect(
      queuedCardTurnOptions(
        { options: { model: 'claude-opus-4-8' }, optionsAgent: 'claude' },
        true,
        { provider: 'claude' }
      )
    ).toEqual({ model: 'claude-opus-4-8' })
    // Legacy untagged card keeps its options on the current provider.
    expect(
      queuedCardTurnOptions({ options: { model: 'claude-opus-4-8' } }, false, {
        provider: 'claude'
      })
    ).toEqual({ model: 'claude-opus-4-8' })

    const card = (
      id: string,
      options?: { model: string },
      optionsAgent?: string,
      targetSelection?: { agent: 'claude' | 'codex'; options?: { model: string } }
    ) => ({
      messageId: id,
      body: {
        kind: 'message' as const,
        role: 'user' as const,
        blocks: [{ type: 'text' as const, text: id }]
      },
      holdReason: null,
      queuedAt: { epoch: 'e1', sequence: 1 },
      ...(options ? { options } : {}),
      ...(optionsAgent ? { optionsAgent } : {}),
      ...(targetSelection ? { targetSelection } : {})
    })

    // On Codex, a Claude-tagged card and a Codex-tagged default card batch cleanly (Claude options dropped).
    const onCodex = queueBatchCompatibility(
      [card('c1', { model: 'claude-opus-4-8' }, 'claude'), card('c2', undefined, 'codex')],
      'codex',
      true
    )
    expect(onCodex).not.toHaveProperty('block')
    if ('runs' in onCodex) {
      expect(onCodex.runs).toHaveLength(1)
      expect(onCodex.runs[0]!.options).toBeNull()
    }

    // Gate-off parity: targetSelection is ignored and same-agent cards batch identically to main.
    const gateOff = queueBatchCompatibility(
      [
        card('c1', { model: 'claude-opus-4-8' }, 'claude', { agent: 'codex' }),
        card('c2', { model: 'claude-opus-4-8' }, 'claude')
      ],
      'claude',
      false
    )
    expect(gateOff).not.toHaveProperty('block')
    if ('runs' in gateOff) {
      expect(gateOff.runs).toHaveLength(1)
      expect(gateOff.runs[0]!.options).toEqual({ model: 'claude-opus-4-8' })
    }
  })

  it('gate-off keeps queued card options identical to main and does not switch agents', async () => {
    gate.released = false
    const current = await createRig()
    await current.store.replaceSessionOptions({
      sessionId: SESSION,
      fence: current.store.getConversation(SESSION)!.currentFence,
      options: { model: 'claude-opus-4-8' },
      now: 1_700_000_000_000
    })
    const running = await current.workingSend()
    const queued = await current.send('Stay on Claude', 'queue-if-active', {
      carried: { model: 'claude-opus-4-8' },
      optionsAgent: 'claude',
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    }).result
    expect(queued).toMatchObject({ ok: true, value: { queued: {} } })
    const before = current.dispatch.mock.calls.length
    await current.settleAccepted(running, 'running')
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(current.dispatch.mock.calls[before]![0].executionOptions?.model).toBe('claude-opus-4-8')
  })

  it('handoff consumption uses providerSwitchedAtFence so the second post-switch turn omits repeated handoff', async () => {
    const current = await createRig()
    const first = await current.workingSend()
    current.providerEvents().appendItem(
      { provider: 'claude', sessionId: THREAD, uuid: 't1-reply' },
      {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: 'Prior Claude context.' }]
      },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    await current.host.flushStreamedEvents(SESSION)
    await current.settleAccepted(first, 'first')

    const before = current.dispatch.mock.calls.length
    expect(
      await current.send('First Codex turn', undefined, { targetSelection: { agent: 'codex' } })
        .result
    ).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(JSON.stringify(current.dispatch.mock.calls[before]![0])).toContain(
      'Prior Claude context.'
    )
    await current.settleAccepted(current.dispatch.mock.calls[before]![0].clientMessageId, 'codex-1')
    expect(current.store.getRecord(SESSION)?.providerHandoff).toBeUndefined()

    expect(
      await current.send('Second Codex turn', undefined, {
        fence: current.store.getConversation(SESSION)!.currentFence
      }).result
    ).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 2))
    expect(JSON.stringify(current.dispatch.mock.calls[before + 1]![0])).not.toContain(
      'Prior Claude context.'
    )
  })
})
