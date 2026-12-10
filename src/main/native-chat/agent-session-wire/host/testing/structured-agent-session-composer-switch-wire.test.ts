import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { structuredAgentSessionSendWire } from '../../../../../shared/agent-session/requests/structured-agent-session-send-delivery'
import { structuredAgentSessionFollowUpsQueue } from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'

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

async function createRig(): Promise<QueuedMessageTestRig> {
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

async function startRunningTurn(current: QueuedMessageTestRig, turnId: string): Promise<void> {
  const first = await current.workingSend()
  await current.settleAccepted(first, turnId)
  current
    .providerEvents()
    .appendItem(
      { provider: 'claude', sessionId: THREAD, uuid: turnId },
      { kind: 'turn', turnId, state: 'running' },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await current.host.flushStreamedEvents(SESSION)
}

async function finishRunningTurn(
  current: QueuedMessageTestRig,
  turnId: string,
  replyText: string
): Promise<void> {
  current
    .providerEvents()
    .appendItem(
      { provider: 'claude', sessionId: THREAD, uuid: `${turnId}-reply` },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: replyText }] },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  current
    .providerEvents()
    .appendItem(
      { provider: 'claude', sessionId: THREAD, uuid: turnId },
      { kind: 'turn', turnId, state: 'completed', outcome: 'success', completedAt: NOW },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await current.host.flushStreamedEvents(SESSION)
}

async function listDividers(current: QueuedMessageTestRig) {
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

function card(current: QueuedMessageTestRig, messageId: string) {
  return current.host
    .collaboratorsForTests()
    .sessions.get(SESSION)!
    .journal.queuedMessages.get(messageId)
}

describe('composer send wire into real host admission', () => {
  it.each([
    {
      label: '1. steer setting + Enter',
      marker: 'MARK-1',
      followUpsQueue: false,
      alternate: false
    },
    {
      label: '2. queue setting + Ctrl/Cmd+Enter',
      marker: 'MARK-2',
      followUpsQueue: true,
      alternate: true
    }
  ])(
    '$label with codex picked queues mid-turn and switches at handover',
    async ({ marker, followUpsQueue, alternate }) => {
      const current = await createRig()
      await startRunningTurn(current, 'turn-1')
      const before = current.dispatch.mock.calls.length

      const requested = structuredAgentSessionFollowUpsQueue(followUpsQueue, {
        alternate,
        isWorking: true,
        stopping: false
      })
        ? ('queue-if-active' as const)
        : undefined
      const wire = structuredAgentSessionSendWire({
        requested,
        queueSupported: true,
        targetSelection: { agent: 'codex' },
        currentAgent: 'claude'
      })
      const reply = await current.send(marker, wire.delivery, {
        targetSelection: wire.targetSelection
      }).result

      expect(reply).toMatchObject({ ok: true, value: { queued: { state: 'waiting' } } })
      if (!reply.ok || !('queued' in reply.value)) {
        throw new Error('expected cross-agent send to queue')
      }
      expect(current.dispatch.mock.calls).toHaveLength(before)
      expect(await card(current, reply.value.queued.messageId)).toMatchObject({
        state: 'waiting',
        deliveryMode: 'queue',
        targetSelection: { agent: 'codex' }
      })

      await finishRunningTurn(current, 'turn-1', 'Claude finished its turn.')

      await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
      expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
      expect(await listDividers(current)).toHaveLength(1)
      expect(dispatchedText(current.dispatch.mock.calls.at(-1)!)).toContain(marker)
    }
  )

  it('3. same-agent steer reaches the running agent without queuing or switching', async () => {
    const current = await createRig()
    await startRunningTurn(current, 'turn-1')
    const before = current.dispatch.mock.calls.length

    const requested = structuredAgentSessionFollowUpsQueue(false, {
      alternate: false,
      isWorking: true,
      stopping: false
    })
      ? ('queue-if-active' as const)
      : undefined
    const wire = structuredAgentSessionSendWire({
      requested,
      queueSupported: true,
      targetSelection: { agent: 'claude' },
      currentAgent: 'claude'
    })
    const reply = await current.send('MARK-3', wire.delivery, {
      targetSelection: wire.targetSelection
    }).result

    expect(reply).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(dispatchedText(current.dispatch.mock.calls[before]!)).toContain('MARK-3')
    expect(await current.drafts()).toEqual([])
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(await listDividers(current)).toHaveLength(0)
  })
})
