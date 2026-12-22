import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession
} from '../../../../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { withStructuredChatStatus } from '../../../../runtime/session-lifecycle/projection/runtime-mobile-structured-tab-status'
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

async function listHarnessSwitchDividers(current: QueuedMessageTestRig) {
  const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
  if (!page.ok) {
    throw new Error('expected history page')
  }
  return page.page.items.filter(
    (item) =>
      item.body.kind === 'status' &&
      item.body.presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
  )
}

function dispatchedText(call: [unknown, ...unknown[]]): string {
  return JSON.stringify(call[0])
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
  it('switches an empty chat without emitting a divider or requiring handoff context', async () => {
    const current = await createRig()
    const before = current.dispatch.mock.calls.length
    expect(
      await current.send('First prompt on Codex', undefined, {
        targetSelection: { agent: 'codex' }
      }).result
    ).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(current.store.getRecord(SESSION)?.providerHandoff).toBeUndefined()
    expect(await listHarnessSwitchDividers(current)).toHaveLength(0)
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

  it('drops stale outgoing-harness options on a delayed direct send carrying the previous optionsAgent', async () => {
    const current = await createRig()
    const b1 = current.dispatch.mock.calls.length
    expect(
      await current.send('Switch to Codex', undefined, {
        targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
      }).result
    ).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(b1 + 1))
    await current.settleAccepted(current.dispatch.mock.calls[b1]![0].clientMessageId, 'codex-1')

    const b2 = current.dispatch.mock.calls.length
    expect(
      await current.send('Delayed Claude options', undefined, {
        fence: currentFence(current),
        carried: { model: 'claude-opus-4-8' },
        optionsAgent: 'claude'
      }).result
    ).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(b2 + 1))
    expect(current.dispatch.mock.calls[b2]![0].executionOptions?.model).not.toBe('claude-opus-4-8')
  })

  it('projects the switched live agent onto mobile structured tab summaries', () => {
    const projected = withStructuredChatStatus(
      {
        type: 'agent-session',
        id: 'tab-1',
        title: 'Claude',
        sessionId: SESSION,
        agent: 'claude',
        isActive: true
      },
      'wt-1',
      () => [
        {
          paneKey: `chat:${SESSION}`,
          connectionId: null,
          worktreeId: 'wt-1',
          state: 'done',
          agentType: 'codex',
          prompt: '',
          stateStartedAt: 2_000,
          receivedAt: 2_000
        }
      ]
    )
    expect(projected.agent).toBe('codex')
  })

  it('recovers earlier user prompt and assistant prose on first harness switch behind a 300-tool-call tail', async () => {
    const current = await createRig()
    const firstId = await current.workingSend()
    await appendAssistantReply(
      current,
      'claude',
      'Billing retry uses exponential backoff.',
      'turn-1'
    )
    for (let i = 0; i < 300; i++) {
      current.providerEvents().appendItem(
        { provider: 'claude', sessionId: THREAD, uuid: `tool-tail-${i}` },
        {
          kind: 'tool-call',
          name: 'shell',
          callId: `call-${i}`,
          input: { command: `check-${i}` },
          state: 'completed',
          output: { head: 'ok', byteLength: 2, digest: `d-${i}`, truncated: false }
        },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    }
    await current.host.flushStreamedEvents(SESSION)
    await current.settleAccepted(firstId, 'one')

    const dispatchBefore = current.dispatch.mock.calls.length
    expect(
      await current.send('Summarize the retry limits', undefined, {
        fence: currentFence(current),
        targetSelection: { agent: 'codex' }
      }).result
    ).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBe(dispatchBefore + 1))

    const sentPrompt = dispatchedText(current.dispatch.mock.calls[dispatchBefore]!)
    expect(sentPrompt).toContain('[user] work on this')
    expect(sentPrompt).toContain('Billing retry uses exponential backoff.')
    expect(sentPrompt).toContain('Summarize the retry limits')
  })

  it('clears an active prompt suggestion when switching to a different provider', async () => {
    const current = await createRig()
    let liveState = EMPTY_STRUCTURED_AGENT_SESSION
    const unsubscribeLive = await current.host.subscribe({
      id: 'live-viewer',
      sessionId: SESSION,
      showsPromptSuggestions: true,
      emit: (event) => {
        liveState = reduceStructuredAgentSession(liveState, { type: 'event', event })
      }
    })
    try {
      const firstId = await current.workingSend()
      await appendAssistantReply(current, 'claude', 'Original Claude context.', 'turn-1')
      await current.settleAccepted(firstId, 'one')
      current.providerEvents().setPromptSuggestion?.({
        id: 'suggestion-1',
        text: 'Follow up with Claude'
      })
      await current.host.flushStreamedEvents(SESSION)
      await eventually(() =>
        expect(liveState.promptSuggestion).toEqual({
          id: 'suggestion-1',
          text: 'Follow up with Claude'
        })
      )

      const dispatchBefore = current.dispatch.mock.calls.length
      expect(
        await current.send('Switch to Codex', undefined, {
          fence: currentFence(current),
          targetSelection: { agent: 'codex' }
        }).result
      ).toMatchObject({ ok: true })
      await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(dispatchBefore + 1))

      await eventually(() => expect(liveState.promptSuggestion).toBeNull())

      let latePromptSuggestion: unknown = 'unset'
      const unsubscribeLate = await current.host.subscribe({
        id: 'late-viewer',
        sessionId: SESSION,
        showsPromptSuggestions: true,
        emit: (event) => {
          if (event.type === 'batch' && 'promptSuggestion' in event) {
            latePromptSuggestion = event.promptSuggestion
          }
        }
      })
      try {
        await eventually(() => expect(latePromptSuggestion).toBeNull())
      } finally {
        unsubscribeLate()
      }
    } finally {
      unsubscribeLive()
    }
  })
})
