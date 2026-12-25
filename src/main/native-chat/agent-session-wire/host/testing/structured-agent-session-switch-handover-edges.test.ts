import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionRefusalError } from '../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { ManagedCodexHomeTemporarilyUnavailableError } from '../../../../codex-accounts/managed-homes/host-codex-managed-home-ownership'
import type { AgentChildWorkEvidence } from '../../../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import type { AgentChildWorkView } from '../../../../../shared/agent-status/child-work/agent-status-child-work-view'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { AgentSessionExecutionOptions } from '../../../../../shared/agent-session/options/protocol/agent-session-execution-options'
import type { StructuredAgentSessionTargetSelection } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { queueBatchCompatibility } from '../../../../../shared/agent-session/view/structured-agent-session-queue-batch'
import { AgentSessionAcquisitionRefusal } from '../../providers/structured-agent-session-adapter-errors'
import { StructuredAgentRegistry } from '../../providers/structured-agent-registry'
import { claudeAndCodexDeclared } from '../../providers/testing/structured-agent-session-adapter-router.test-fixture'
import { childRecord } from '../../recovery/testing/structured-agent-session-restart-resume.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestAttachParams,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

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

async function createRig(
  overrides: Parameters<typeof createQueuedMessageTestRig>[0] = {}
): Promise<QueuedMessageTestRig> {
  const { hostDeps, ...rest } = overrides
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    ...rest,
    hostDeps: {
      isProviderSwitchReleased: () => gate.released,
      resolveSwitchAccountHome: async (agent) => (agent === 'codex' ? codexHome : claudeHome),
      ...hostDeps
    }
  })
  return rig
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

async function listDividers(current: QueuedMessageTestRig) {
  const page = await current.host.history({ sessionId: SESSION, direction: 'tail', limit: 200 })
  if (!page.ok) {
    throw new Error('expected history page')
  }
  return page.page.items.filter(
    (item) =>
      item.body.kind === 'status' &&
      item.body.presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
  )
}

async function card(current: QueuedMessageTestRig, messageId: string) {
  const journal = current.host.collaboratorsForTests().sessions.get(SESSION)?.journal
  return journal ? journal.queuedMessages.get(messageId) : null
}

function dispatchedText(call: [unknown, ...unknown[]]): string {
  return JSON.stringify(call[0])
}

describe('send-bound in-chat switching edge invariants', () => {
  it('Send all on an unpaused chat holds later runs when Run 0 fails account lookup, then drains on Retry', async () => {
    let codexFails = true
    const current = await createRig({
      hostDeps: {
        resolveSwitchAccountHome: async (agent) => {
          if (agent === 'codex') {
            if (codexFails) {
              throw new Error('Codex account unavailable')
            }
            return codexHome
          }
          return claudeHome
        }
      }
    })
    const first = await current.workingSend()
    await current.settleAccepted(first, 'first')

    // Create a returned Claude card (fail start once), then a returned Codex card (ahead at head) on an unpaused chat.
    await current.host.close(SESSION, 'evict')
    current.failNextStart(new AgentSessionAcquisitionRefusal('Transient offline', 'notSignedIn'))
    const c2 = await current.send('Batch Claude', undefined, {
      fence: current.store.getConversation(SESSION)!.currentFence,
      targetSelection: { agent: 'claude' }
    }).result
    const c2Id = c2.ok && 'submission' in c2.value ? c2.value.clientMessageId : ''
    await eventually(async () =>
      expect(await card(current, c2Id)).toMatchObject({ state: 'returned' })
    )

    // Ensure the chat has no active queue pause before creating the returned Codex card.
    const lift = await current.send('Unpause chat', undefined, {
      fence: current.store.getConversation(SESSION)!.currentFence
    }).result
    expect(lift).toMatchObject({ ok: true, value: { submission: {} } })
    await eventually(() => expect(current.dispatch.mock.calls.length).toBeGreaterThanOrEqual(2))
    await current.settleAccepted(current.dispatch.mock.calls.at(-1)![0].clientMessageId, 'lift')

    const c1 = await current.send('Batch Codex', undefined, {
      fence: current.store.getConversation(SESSION)!.currentFence,
      targetSelection: { agent: 'codex' }
    }).result
    const c1Id = c1.ok && 'submission' in c1.value ? c1.value.clientMessageId : ''
    await eventually(async () =>
      expect(await card(current, c1Id)).toMatchObject({ state: 'returned' })
    )

    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    if (!page.ok || !page.page.queuedMessages || page.page.queuedMessages.length !== 2) {
      throw new Error('expected two returned cards')
    }
    expect(page.page.queuedMessages.map((entry) => entry.messageId)).toEqual([c1Id, c2Id])
    expect(page.page.queuePause).toBeNull()

    // Send all on [Codex, Claude] while Codex lookup fails: Claude Run 1 must stay waiting instead of running out of order.
    const batch = {
      revision: page.page.queuedMessages[0]!.batchRevision!,
      messageIds: page.page.queuedMessages.map((entry) => entry.messageId)
    }
    const before = current.dispatch.mock.calls.length
    const clientMessageId = hostTestOperationId()
    expect(
      await current.host.queuedMessagesSendAll(QUEUED_RIG_CALLER, {
        envelope: {
          ...current.envelope({ batch }, 'agentSession.queuedMessagesSendAll', clientMessageId),
          expectedRuntimeFence: current.store.getConversation(SESSION)!.currentFence
        },
        batch
      })
    ).toMatchObject({ ok: true, value: { clientMessageId } })

    await eventually(async () => {
      expect(await card(current, c1Id)).toMatchObject({ state: 'returned' })
      expect(
        current.host.collaboratorsForTests().conversationDelivery.loop.isRunning(SESSION)
      ).toBe(false)
    })
    // ast-grep-ignore: test-no-real-time-wait -- proving no out-of-order drain happens needs a short window.
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(current.dispatch.mock.calls).toHaveLength(before)
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(await card(current, c2Id)).toMatchObject({ state: 'waiting' })

    // Once Codex succeeds on Retry, Claude Run 1 drains automatically right after Codex finishes.
    codexFails = false
    expect(await current.sendNow(c1Id)).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    await current.settleAccepted(
      current.dispatch.mock.calls[before]![0].clientMessageId,
      'codex-ok'
    )

    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 2))
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(dispatchedText(current.dispatch.mock.calls[before + 1]!)).toContain('Batch Claude')
  })

  it('reopened chat starts a fresh account lookup instead of reusing a closed session flight', async () => {
    let rejectStale: ((err: Error) => void) | undefined
    let call = 0
    const current = await createRig({
      hostDeps: {
        resolveSwitchAccountHome: () => {
          call += 1
          if (call === 1) {
            return new Promise<typeof codexHome>((_resolve, reject) => {
              rejectStale = reject
            })
          }
          return Promise.resolve(codexHome)
        }
      }
    })
    const first = await current.workingSend()
    await current.settleAccepted(first, 'first')

    const s1 = await current.send('First session Codex', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    expect(s1).toMatchObject({ ok: true, value: { submission: {} } })
    await eventually(() => expect(call).toBe(1))

    await current.host.close(SESSION, 'evict')
    const before = current.dispatch.mock.calls.length
    const s2 = await current.send('Reopened session Codex', undefined, {
      fence: current.store.getConversation(SESSION)!.currentFence,
      targetSelection: { agent: 'codex' }
    }).result
    expect(s2).toMatchObject({ ok: true, value: { submission: {} } })
    rejectStale?.(new Error('stale failure from closed session'))

    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(call).toBe(2)
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
  })

  it('immediate same-agent sends apply explicit targetSelection.options and preserve captured options on recovery', async () => {
    const current = await createRig({
      probeOwner: async () => ({ outcome: 'pid-absent' })
    })
    await current.store.replaceSessionOptions({
      sessionId: SESSION,
      fence: current.store.getConversation(SESSION)!.currentFence,
      options: { model: 'claude-opus-4-8' },
      now: 1_700_000_000_000
    })
    const first = await current.workingSend()
    await current.settleAccepted(first, 'first')
    const before = current.dispatch.mock.calls.length

    const sent = await current.send('Use Sonnet explicitly', undefined, {
      targetSelection: { agent: 'claude', options: { model: 'claude-sonnet-5-5' } }
    }).result
    expect(sent).toMatchObject({
      ok: true,
      value: { submission: { options: { model: 'claude-sonnet-5-5' } } }
    })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.dispatch.mock.calls[before]![0].executionOptions?.model).toBe(
      'claude-sonnet-5-5'
    )
    await current.settleAccepted(current.dispatch.mock.calls[before]![0].clientMessageId, 'sonnet')

    await current.store.replaceSessionOptions({
      sessionId: SESSION,
      fence: current.store.getConversation(SESSION)!.currentFence,
      options: { model: 'claude-sonnet-5-5' },
      now: 1_700_000_000_001
    })
    await current.host.close(SESSION, 'evict')
    current.failNextStart(new AgentSessionAcquisitionRefusal('Offline', 'notSignedIn'))
    const failed = await current.send('Preserve captured options', undefined, {
      fence: current.store.getConversation(SESSION)!.currentFence,
      targetSelection: { agent: 'claude' }
    }).result
    const failedId = failed.ok && 'submission' in failed.value ? failed.value.clientMessageId : ''
    await eventually(async () =>
      expect(await card(current, failedId)).toMatchObject({
        state: 'returned',
        options: { model: 'claude-sonnet-5-5' },
        targetSelection: { agent: 'claude' }
      })
    )
  })

  it('queueBatchCompatibility discards outgoing card.options after an in-batch switch without blocking Send all', () => {
    const mk = (
      id: string,
      options: AgentSessionExecutionOptions | undefined,
      targetSelection?: StructuredAgentSessionTargetSelection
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
      ...(targetSelection ? { targetSelection } : {})
    })
    const withExplicit = queueBatchCompatibility(
      [
        mk(
          'c1',
          { model: 'claude-opus-4-8' },
          { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
        ),
        mk('c2', { model: 'claude-opus-4-8' })
      ],
      'claude',
      true
    )
    expect(withExplicit).not.toHaveProperty('block')
    if ('runs' in withExplicit) {
      expect(withExplicit.runs).toHaveLength(1)
      expect(withExplicit.runs[0]!.cards.map((c) => c.messageId)).toEqual(['c1', 'c2'])
      expect(withExplicit.runs[0]!.options).toEqual({ model: 'gpt-6.2-sol' })
    }

    const withOmitted = queueBatchCompatibility(
      [
        mk('c1', { model: 'claude-opus-4-8' }, { agent: 'codex' }),
        mk('c2', { model: 'claude-opus-4-8' })
      ],
      'claude',
      true
    )
    expect(withOmitted).not.toHaveProperty('block')
    if ('runs' in withOmitted) {
      expect(withOmitted.runs).toHaveLength(1)
      expect(withOmitted.runs[0]!.options).toBeNull()
    }
  })

  it('switching back to fromProvider on a different account appends a divider back', async () => {
    const claudeAccountB = {
      variable: 'CLAUDE_CONFIG_DIR',
      path: '/private-fixture/claude-b'
    } as const
    const current = await createRig({
      hostDeps: {
        resolveSwitchAccountHome: async (agent) => (agent === 'codex' ? codexHome : claudeAccountB)
      }
    })
    const first = await current.workingSend()
    await appendAssistantReply(current, 'History on Claude A.', 'turn-1')
    await current.settleAccepted(first, 'first')

    current.failNextStart(new AgentSessionAcquisitionRefusal('Codex offline', 'notSignedIn'))
    const toCodex = await current.send('Try Codex', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    expect(toCodex).toMatchObject({ ok: true, value: { submission: {} } })
    await eventually(async () => expect(await listDividers(current)).toHaveLength(1))
    await eventually(() =>
      expect(
        current.host.collaboratorsForTests().conversationDelivery.loop.isRunning(SESSION)
      ).toBe(false)
    )

    const before = current.dispatch.mock.calls.length
    const back = await current.send('Back on Claude B', undefined, {
      fence: current.store.getConversation(SESSION)!.currentFence,
      targetSelection: { agent: 'claude' }
    }).result
    expect(back).toMatchObject({ ok: true, value: { submission: {} } })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect((await listDividers(current)).map((item) => item.body)).toMatchObject([
      { harnessSwitch: { fromAgent: 'claude', toAgent: 'codex' } },
      { harnessSwitch: { fromAgent: 'codex', toAgent: 'claude' } }
    ])
  })

  it('gate-off skips custody checks while gate-on queues picked sends when work is owed', async () => {
    let owed = false
    const hasOpenDispatch = vi.fn(() => owed)
    const current = await createRig({ hostDeps: { hasOpenDispatch } })

    const first = await current.workingSend()
    await current.settleAccepted(first, 'first')
    hasOpenDispatch.mockClear()

    gate.released = false
    const gateOffSend = await current.send('Gate off pick', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    expect(gateOffSend).toMatchObject({ ok: true, value: { submission: {} } })
    expect(hasOpenDispatch).not.toHaveBeenCalled()
    await eventually(() => expect(current.dispatch.mock.calls.length).toBeGreaterThanOrEqual(2))
    await current.settleAccepted(current.dispatch.mock.calls.at(-1)![0].clientMessageId, 'off')

    gate.released = true
    owed = true
    const queuedPick = await current.send('Queued while owed', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    expect(queuedPick).toMatchObject({ ok: true, value: { queued: {} } })
    expect(hasOpenDispatch).toHaveBeenCalledTimes(1)

    if (!queuedPick.ok || !('queued' in queuedPick.value)) {
      throw new Error('expected a queued pick')
    }
    const { messageId } = queuedPick.value.queued
    const deliveries = current.dispatch.mock.calls.length
    expect(await current.sendNow(messageId)).toMatchObject({
      ok: false,
      refusal: { code: 'agent_session_operation_invalid', details: { reason: 'workerTaskOpen' } }
    })
    expect(await current.handoff(messageId)).toBeUndefined()
    expect(await card(current, messageId)).toMatchObject({ state: 'waiting' })

    // Send all also refuses a cross-agent batch while the worker task is open, leaving both cards intact.
    const secondPick = await current.send('Second queued while owed', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    if (!secondPick.ok || !('queued' in secondPick.value)) {
      throw new Error('expected a second queued pick')
    }
    const secondId = secondPick.value.queued.messageId
    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    if (!page.ok || !page.page.queuedMessages || page.page.queuedMessages.length !== 2) {
      throw new Error('expected two queued picks')
    }
    const batch = {
      revision: page.page.queuedMessages[0]!.batchRevision!,
      messageIds: page.page.queuedMessages.map((entry) => entry.messageId)
    }
    const batchId = hostTestOperationId()
    expect(
      await current.host.queuedMessagesSendAll(QUEUED_RIG_CALLER, {
        envelope: {
          ...current.envelope({ batch }, 'agentSession.queuedMessagesSendAll', batchId),
          expectedRuntimeFence: current.store.getConversation(SESSION)!.currentFence
        },
        batch
      })
    ).toMatchObject({
      ok: false,
      refusal: { code: 'agent_session_operation_invalid', details: { reason: 'workerTaskOpen' } }
    })
    expect(await current.handoff(messageId)).toBeUndefined()
    expect(await current.handoff(secondId)).toBeUndefined()
    expect(await card(current, messageId)).toMatchObject({ state: 'waiting' })
    expect(await card(current, secondId)).toMatchObject({ state: 'waiting' })

    owed = false
    expect(await current.sendNow(messageId)).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(deliveries + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
  })

  it('refuses cross-agent sendNow during a running worker turn and queues/refuses while child work owes a wake-up', async () => {
    let owed = true
    let childWork: AgentChildWorkView[] = []
    const current = await createRig({
      hostDeps: {
        hasOpenDispatch: () => owed,
        statusSink: { publish: () => {}, forget: () => {}, readChildWork: () => childWork }
      }
    })
    const running = await current.workingSend()
    const picked = await current.send('Switch while worker runs', 'queue-if-active', {
      targetSelection: { agent: 'codex' }
    }).result
    if (!picked.ok || !('queued' in picked.value)) {
      throw new Error('expected pick to queue while worker runs')
    }
    expect(await current.sendNow(picked.value.queued.messageId)).toMatchObject({
      ok: false,
      refusal: { code: 'agent_session_operation_invalid', details: { reason: 'workerTaskOpen' } }
    })
    expect(current.interruptTurn).not.toHaveBeenCalled()

    await current.settleAccepted(running, 'running')
    expect(
      await current.host.queuedMessageDelete(QUEUED_RIG_CALLER, {
        envelope: current.envelope(
          { messageId: picked.value.queued.messageId },
          'agentSession.queuedMessageDelete',
          hostTestOperationId()
        ),
        messageId: picked.value.queued.messageId
      })
    ).toMatchObject({ ok: true, value: { deleted: true } })

    // Worker task ended, but settled child work still owes the current agent a wake-up turn.
    owed = false
    childWork = [
      childRecord({ id: 'bg-1', kind: 'command', state: 'done', settledAt: HOST_TEST_NOW + 60_000 })
    ]
    const bgPick = await current.send('Switch while background task owes wake-up', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    expect(bgPick).toMatchObject({ ok: true, value: { queued: {} } })
    if (!bgPick.ok || !('queued' in bgPick.value)) {
      throw new Error('expected pick to queue while child work owes wake-up')
    }
    expect(await current.sendNow(bgPick.value.queued.messageId)).toMatchObject({
      ok: false,
      refusal: {
        code: 'agent_session_operation_invalid',
        details: { reason: 'backgroundTasksRunning' }
      }
    })
    expect(await current.handoff(bgPick.value.queued.messageId)).toBeUndefined()

    // Once the owed wake-up clears, the queued drain automatically switches and dispatches.
    childWork = []
    const deliveries = current.dispatch.mock.calls.length
    current.host.collaboratorsForTests().clientDelivery.publishGenerationEnded(SESSION)
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(deliveries + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
  })

  it.each([
    { wakes: 'none' as const, switches: true },
    { wakes: undefined, switches: false }
  ])(
    'holds a pick while a subagent runs, then switches only if no wake-up can follow (wakes: $wakes)',
    async ({ wakes, switches }) => {
      let childWork: AgentChildWorkView[] = []
      const current = await createRig({
        agent: undefined,
        hostDeps: {
          agents: new StructuredAgentRegistry(
            claudeAndCodexDeclared()
              .registrations()
              .map(({ definition, adapter }) => ({
                definition:
                  definition.agent === 'codex' && wakes === undefined
                    ? { ...definition, wakesOnBackgroundExit: undefined }
                    : definition,
                adapter
              }))
          ),
          statusSink: { publish: () => {}, forget: () => {}, readChildWork: () => childWork }
        }
      })
      await current.settleAccepted(await current.workingSend(), 'running')
      const handle = { idKind: 'task_id', id: 'sub-1' } as const
      current.host.publishChildWorkEvidence(SESSION, [
        {
          type: 'live',
          observedAt: HOST_TEST_NOW,
          child: {
            handle,
            kind: 'agent',
            residency: 'background',
            state: 'working',
            stoppable: true
          }
        }
      ])
      const deliveries = current.dispatch.mock.calls.length
      const pick = await current.send('On Claude', undefined, {
        targetSelection: { agent: 'claude' }
      }).result
      if (!pick.ok || !('queued' in pick.value)) {
        throw new Error('expected pick to queue while the subagent runs')
      }
      const { messageId } = pick.value.queued
      expect(await current.sendNow(messageId)).toMatchObject({
        ok: false,
        refusal: { details: { reason: 'backgroundTasksRunning' } }
      })

      const settledAt = HOST_TEST_NOW + 60_000
      childWork = [childRecord({ id: 'sub-1', kind: 'agent', state: 'done', settledAt })]
      current.host.publishChildWorkEvidence(SESSION, [
        { type: 'ended', observedAt: settledAt, handle, outcome: 'succeeded' }
      ])
      if (switches) {
        await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(deliveries + 1))
        expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
        expect(await current.drafts()).toEqual([])
      } else {
        expect(await current.sendNow(messageId)).toMatchObject({
          ok: false,
          refusal: { details: { reason: 'backgroundTasksRunning' } }
        })
        expect(current.dispatch.mock.calls).toHaveLength(deliveries)
        expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
      }
    }
  )

  it('switches away from an exited agent whose child work settled after its last turn', async () => {
    let childWork: AgentChildWorkView[] = []
    const current = await createRig({
      hostDeps: {
        statusSink: { publish: () => {}, forget: () => {}, readChildWork: () => childWork }
      }
    })
    await current.settleAccepted(await current.workingSend(), 'running')
    const { lifetime } = current.host.collaboratorsForTests()
    await current.host.serialize(SESSION, () =>
      lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
    )
    childWork = [
      childRecord({ id: 'bg-1', kind: 'agent', state: 'done', settledAt: HOST_TEST_NOW + 60_000 })
    ]
    const deliveries = current.dispatch.mock.calls.length
    const pick = await current.send('Switch after stop', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    expect(pick).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(deliveries + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
  })

  it('switches away from a live usage-limited agent whose subagents settled after its failed turn', async () => {
    let childWork: AgentChildWorkView[] = []
    const current = await createRig({
      hostDeps: {
        statusSink: { publish: () => {}, forget: () => {}, readChildWork: () => childWork }
      }
    })
    await eventually(() =>
      expect(current.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
    const { journal } = await current.host.conversation(SESSION)
    const fence = current.store.getRecord(SESSION)!.lease.runtimeFence
    await appendUsageLimitedTurn(journal, { fence, resetsAt: HOST_TEST_NOW + 60_000 })
    childWork = [
      childRecord({ id: 'sub-1', kind: 'agent', state: 'done', settledAt: HOST_TEST_NOW + 60_000 })
    ]
    const deliveries = current.dispatch.mock.calls.length
    const pick = await current.send('continue', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    expect(pick).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(deliveries + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
  })

  it('counts a reattached relay run usage limit from before the reattach as spending its live agent', async () => {
    let childWork: AgentChildWorkView[] = []
    const current = await createRig({
      hostDeps: {
        statusSink: { publish: () => {}, forget: () => {}, readChildWork: () => childWork }
      }
    })
    const child = () => current.host.collaboratorsForTests().sessions.get(SESSION)?.child
    await eventually(() => expect(child()?.phase).toBe('ready'))
    const { store } = current
    const launchFence = store.getRecord(SESSION)!.lease.runtimeFence
    const { journal } = await current.host.conversation(SESSION)
    await appendUsageLimitedTurn(journal, { fence: launchFence, resetsAt: HOST_TEST_NOW + 60_000 })
    await current.host.close(SESSION, 'evict')
    const attached = await current.host.attach(
      QUEUED_RIG_CALLER,
      hostTestAttachParams(store.getConversation(SESSION)!.currentFence, {
        provider: 'claude',
        agent: 'claude',
        accountHome: claudeHome,
        providerHandle: { kind: 'claude', sessionId: THREAD, leafUuid: null }
      })
    )
    expect(attached).toMatchObject({ ok: true })
    await eventually(() => expect(child()?.phase).toBe('ready'))
    const fence = child()!.fence
    expect(fence).toBeGreaterThan(launchFence)
    // The relay kept the agent launched at `launchFence` and reattached it at `fence`.
    const readRecord = store.getRecord.bind(store)
    vi.spyOn(store, 'getRecord').mockImplementation((id) => {
      const record = readRecord(id)
      return (
        record && {
          ...record,
          lastRunPlacement: {
            fence,
            kind: 'relayed',
            launchFence,
            relayId: 'relay-1',
            daemon: { instance: 'daemon-1', pid: 1, startedAtMs: 1 },
            agent: { hostId: 'local', pid: 2, processStartTimeMs: null, spawnToken: 'agent-1' }
          }
        }
      )
    })
    childWork = [
      childRecord({ id: 'sub-1', kind: 'agent', state: 'done', settledAt: HOST_TEST_NOW + 60_000 })
    ]
    const deliveries = current.dispatch.mock.calls.length
    const pick = await current.send('continue', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    expect(pick).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(deliveries + 1))
    expect(readRecord(SESSION)?.provider).toBe('codex')
  })

  it('keeps blocking a live usage-limited switch for an open background command, then switches past an open subagent', async () => {
    const liveChild = (id: string, kind: 'agent' | 'command'): AgentChildWorkEvidence => ({
      type: 'live',
      observedAt: HOST_TEST_NOW,
      child: {
        handle: { idKind: 'task_id', id },
        kind,
        residency: 'background',
        state: 'working',
        stoppable: true
      }
    })
    const current = await createRig()
    await eventually(() =>
      expect(current.host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
    )
    const { journal } = await current.host.conversation(SESSION)
    await appendUsageLimitedTurn(journal, {
      fence: current.store.getRecord(SESSION)!.lease.runtimeFence,
      resetsAt: HOST_TEST_NOW + 60_000
    })
    current.host.publishChildWorkEvidence(SESSION, [
      liveChild('sub-1', 'agent'),
      liveChild('cmd-1', 'command')
    ])
    const picked = await current.send('continue', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    expect(picked).toMatchObject({ ok: true, value: { queued: {} } })
    if (!picked.ok || !('queued' in picked.value)) {
      throw new Error('expected pick to queue while background command is open')
    }
    expect(await current.sendNow(picked.value.queued.messageId)).toMatchObject({
      ok: false,
      refusal: {
        code: 'agent_session_operation_invalid',
        details: { reason: 'backgroundTasksRunning' }
      }
    })
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')

    const deliveries = current.dispatch.mock.calls.length
    // Real adapters emit session-ended when closing the evicted child, clearing its open-child-work tracker.
    current.closeSession.mockImplementationOnce(async () => {
      current.host.publishChildWorkEvidence(SESSION, [
        { type: 'session-ended', observedAt: HOST_TEST_NOW + 10_000 }
      ])
      return true
    })
    current.host.publishChildWorkEvidence(SESSION, [
      {
        type: 'ended',
        observedAt: HOST_TEST_NOW + 10_000,
        handle: { idKind: 'task_id', id: 'cmd-1' },
        outcome: 'succeeded'
      }
    ])
    current.host.collaboratorsForTests().clientDelivery.publishGenerationEnded(SESSION)
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(deliveries + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
  })

  it('failed switch account lookup returns a typed agentSwitchFailed card with display names and no divider', async () => {
    const current = await createRig({
      hostDeps: {
        resolveSwitchAccountHome: async (agent) => {
          if (agent === 'codex') {
            throw agentSessionRefusalError('agent_session_operation_invalid', {
              reason: 'notSignedIn'
            })
          }
          return claudeHome
        }
      }
    })
    const first = await current.workingSend()
    await current.settleAccepted(first, 'first')

    const sent = await current.send('Switch to Codex', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    expect(sent).toMatchObject({ ok: true, value: { submission: {} } })
    const messageId = sent.ok && 'submission' in sent.value ? sent.value.clientMessageId : ''

    await eventually(async () =>
      expect(await card(current, messageId)).toMatchObject({ state: 'returned' })
    )
    expect(await card(current, messageId)).toMatchObject({
      state: 'returned',
      returnedReason:
        "Couldn't switch to Codex: it isn't signed in here. Sign in to Codex, then send this message again. This chat is still on Claude.",
      returnedRejection: {
        kind: 'agentSwitchFailed',
        agentSwitch: { toAgent: 'codex', cause: 'noAccount' },
        neverReachedAgent: true
      }
    })
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(await listDividers(current)).toHaveLength(0)
  })

  it('temporarily unreadable switch account lookup returns generic agentSwitchFailed copy instead of noAccount', async () => {
    const current = await createRig({
      hostDeps: {
        resolveSwitchAccountHome: async (agent) => {
          if (agent === 'codex') {
            throw new ManagedCodexHomeTemporarilyUnavailableError()
          }
          return claudeHome
        }
      }
    })
    const first = await current.workingSend()
    await current.settleAccepted(first, 'first')

    const sent = await current.send('Switch to Codex', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    expect(sent).toMatchObject({ ok: true, value: { submission: {} } })
    const messageId = sent.ok && 'submission' in sent.value ? sent.value.clientMessageId : ''

    await eventually(async () =>
      expect(await card(current, messageId)).toMatchObject({ state: 'returned' })
    )
    const returned = await card(current, messageId)
    expect(returned).toMatchObject({
      state: 'returned',
      returnedReason: "Couldn't switch agents, so this chat stays on Claude."
    })
    expect(returned?.returnedRejection).toEqual({
      kind: 'agentSwitchFailed',
      neverReachedAgent: true
    })
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(await listDividers(current)).toHaveLength(0)
  })

  it('refuses a pick at send time when the host does not support the target agent', async () => {
    const current = await createRig()
    const first = await current.workingSend()
    await current.settleAccepted(first, 'first')
    const before = current.dispatch.mock.calls.length

    const refused = await current.send('Switch to unsupported', undefined, {
      targetSelection: { agent: 'antigravity' }
    }).result
    expect(refused).toMatchObject({
      ok: false,
      refusal: {
        code: 'agent_session_operation_invalid',
        details: { reason: 'pickUnavailable', agent: 'claude', targetAgent: 'antigravity' },
        message:
          "Antigravity isn't available on the computer running this chat, so this chat stays on Claude. Install Antigravity there or pick another agent."
      }
    })
    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    expect(page.ok && page.page.queuedMessages).toEqual([])
    expect(current.dispatch.mock.calls).toHaveLength(before)
  })
})
