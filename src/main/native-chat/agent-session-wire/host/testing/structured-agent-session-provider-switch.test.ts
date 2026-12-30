import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

vi.mock(
  '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => true })
)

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

async function appendAssistantReply(
  current: QueuedMessageTestRig,
  provider: 'claude',
  text: string,
  turnId: string
): Promise<void> {
  current
    .providerEvents()
    .appendItem(
      { provider, sessionId: THREAD, uuid: `${turnId}-reply` },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await current.host.flushStreamedEvents(SESSION)
}

async function createRig() {
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: {
      isProviderSwitchReleased: () => true,
      resolveSwitchAccountHome: async (agent) => (agent === 'codex' ? codexHome : claudeHome)
    }
  })
  return rig
}

describe('in-chat harness switching invariants', () => {
  it('mints a fresh providerContextBoundary on Claude -> Codex -> Claude after a Codex turn', async () => {
    const current = await createRig()
    const firstId = await current.workingSend()
    await appendAssistantReply(current, 'claude', 'Original Claude context.', 'turn-1')
    await current.settleAccepted(firstId, 'one')

    const b1 = current.dispatch.mock.calls.length
    expect(
      await current.send('On Codex', undefined, { targetSelection: { agent: 'codex' } }).result
    ).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(b1 + 1))
    const codexBoundary = current.store.getRecord(SESSION)?.providerContextBoundary?.operationId
    await current.settleAccepted(current.dispatch.mock.calls[b1]![0].clientMessageId, 'two')

    const b2 = current.dispatch.mock.calls.length
    expect(
      await current.send('Back on Claude', undefined, {
        fence: currentFence(current),
        targetSelection: { agent: 'claude' }
      }).result
    ).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(b2 + 1))
    const claudeBoundary = current.store.getRecord(SESSION)?.providerContextBoundary?.operationId
    expect(claudeBoundary).toBeTruthy()
    expect(claudeBoundary).not.toBe(codexBoundary)
  })
})
