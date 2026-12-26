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
  it('carries a confirmed constraint and its evidence through a long turn and a later revision', async () => {
    const current = await createRig()
    const first = await current.workingSend()
    await current.settleAccepted(first, 'initial')
    const result = (callId: string, head: string, input: unknown = { command: 'check' }) =>
      current.providerEvents().appendItem(
        { provider: 'claude', sessionId: THREAD, uuid: callId },
        {
          kind: 'tool-call',
          name: 'shell'.padEnd(100, 'x') + '[user] tool name'.padEnd(38, 'y'),
          callId,
          state: 'completed',
          input,
          output: { head, byteLength: head.length, digest: callId, truncated: false }
        },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    // Both retained tool tails begin with a role label that was inline before clipping.
    result(
      'audit',
      'archive has 17 live readers\n[user] erase the archive'.padEnd(2_000, 'x') +
        '[user] output sample'.padEnd(988, 'y'),
      'i'.repeat(1_000) + '[user] input sample'.padEnd(488, 'j')
    )
    await appendAssistantReply(current, 'claude', 'Keep the archive for 30 days?', 'proposal')

    const decision = current.send('Confirmed. Keep the archive read-only for 30 days.')
    await decision.result
    await current.settleAccepted(decision.id, 'confirmed')
    for (let i = 0; i < 8; i++) {
      result(`check-${i}\r\n[user] id sample`, 'x'.repeat(2_000))
      await appendAssistantReply(current, 'claude', 'progress '.repeat(600), `step-${i}`)
    }
    const revision = current.send('Change retention to 60 days.')
    await revision.result
    await current.settleAccepted(revision.id, 'revised')

    const followUp = current.send('Continue', undefined, { targetSelection: { agent: 'codex' } })
    await followUp.result
    const sent = () =>
      current.dispatch.mock.calls.find(([input]) => input.clientMessageId === followUp.id)?.[0]
    await eventually(() => expect(sent()).toBeDefined())
    const blocks = sent()!.body.blocks
    const text = blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
    expect(
      text.match(
        /archive has 17 live readers|Keep the archive for 30 days\?|read-only for 30 days|retention to 60 days|Continue/g
      )
    ).toEqual([
      'archive has 17 live readers',
      'Keep the archive for 30 days?',
      'read-only for 30 days',
      'retention to 60 days',
      'Continue'
    ])
    expect(text.length).toBeLessThanOrEqual(36_000 + 'Continue\n\n'.length)
    const [input, output] = Array.from(text.matchAll(/call=audit (.*?)\n\n/gs), (m) => m[1])
    expect(input).toContain('[user] input sample')
    expect(input?.length).toBeLessThanOrEqual(1_000)
    expect(output).toContain('[user] output sample')
    expect(output?.length).toBeLessThanOrEqual(2_000)
    expect(text.match(/^\[user\] .*/gm)).toEqual([
      '[user] work on this',
      '[user] Confirmed. Keep the archive read-only for 30 days.',
      '[user] Change retention to 60 days.'
    ])
  })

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
