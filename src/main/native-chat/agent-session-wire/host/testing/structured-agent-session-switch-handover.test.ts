import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../../../../sqlite/sync-database'
import { journalDomainDatabasePath } from '../../../agent-session-journal/database/journal-host-database'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import {
  claudeAndCodexDeclared,
  structuredAgentsDeclaringNothing
} from '../../providers/testing/structured-agent-session-adapter-router.test-fixture'
import { AgentSessionAcquisitionRefusal } from '../../providers/structured-agent-session-adapter-errors'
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

const gate = vi.hoisted(() => ({ released: true }))
vi.mock(
  '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => gate.released })
)

const claudeHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const
const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const
const piHome = { variable: 'PI_CODING_AGENT_DIR', path: '/private-fixture/pi' } as const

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
      resolveSwitchAccountHome: async (agent) =>
        agent === 'codex' ? codexHome : agent === 'pi' ? piHome : claudeHome,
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

describe('send-bound in-chat switching at handover', () => {
  it('1. idle switch admits an ordinary submission, switches at handover, writes one divider, and hands off context once', async () => {
    const current = await createRig()
    const first = await current.workingSend()
    await appendAssistantReply(current, 'Claude inspected auth.ts.', 'turn-1')
    await current.settleAccepted(first, 'first')
    const before = current.dispatch.mock.calls.length

    const sent = await current.send('Continue on Codex', undefined, {
      carried: { model: 'claude-opus-4-8' },
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    }).result
    expect(sent).toMatchObject({ ok: true, value: { submission: { dispatchState: 'pending' } } })
    expect(sent.ok && 'queued' in sent.value).toBe(false)

    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(await listDividers(current)).toHaveLength(1)
    expect(dispatchedText(current.dispatch.mock.calls[before]!)).toContain(
      'Claude inspected auth.ts.'
    )
    expect(dispatchedText(current.dispatch.mock.calls[before]!)).toContain('Continue on Codex')
    expect(current.dispatch.mock.calls[before]![0].executionOptions?.model).toBe('gpt-6.2-sol')

    const codexId = current.dispatch.mock.calls[before]![0].clientMessageId
    await current.settleAccepted(codexId, 'codex-1')
    expect(current.store.getRecord(SESSION)?.providerHandoff).toBeUndefined()

    const followUp = await current.send('Second Codex turn', undefined, {
      fence: current.store.getConversation(SESSION)!.currentFence,
      targetSelection: { agent: 'codex' }
    }).result
    expect(followUp).toMatchObject({ ok: true, value: { submission: {} } })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 2))
    expect(dispatchedText(current.dispatch.mock.calls[before + 1]!)).not.toContain(
      'Claude inspected auth.ts.'
    )
    expect(await listDividers(current)).toHaveLength(1)
  })

  it('2. queued switch waits while busy, switches at handover, and drops stale outgoing-agent card options', async () => {
    const current = await createRig()
    const running = await current.workingSend()
    const picked = await current.send('Run on Codex', 'queue-if-active', {
      carried: { model: 'claude-opus-4-8' },
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    }).result
    const plain = await current.send('Plain follow-up', 'queue-if-active', {
      carried: { model: 'claude-opus-4-8' }
    }).result
    if (!picked.ok || !('queued' in picked.value) || !plain.ok || !('queued' in plain.value)) {
      throw new Error('expected queued cards')
    }
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')

    await current.settleAccepted(running, 'running')
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(2))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(current.dispatch.mock.calls[1]![0].executionOptions?.model).toBe('gpt-6.2-sol')

    await current.settleAccepted(current.dispatch.mock.calls[1]![0].clientMessageId, 'codex-1')
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(3))
    expect(current.dispatch.mock.calls[2]![0].executionOptions?.model).toBeUndefined()
  })

  it('3. steer of another agent becomes a queued card that never steers and switches once the turn ends', async () => {
    const current = await createRig()
    const running = await current.workingSend()
    const before = current.dispatch.mock.calls.length

    const steered = await current.send('Steer to Codex', undefined, {
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    }).result
    expect(steered).toMatchObject({ ok: true, value: { queued: { state: 'waiting' } } })
    if (!steered.ok || !('queued' in steered.value)) {
      throw new Error('expected steer to another agent to become a card')
    }
    expect(await card(current, steered.value.queued.messageId)).toMatchObject({
      deliveryMode: 'queue',
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    })
    expect(current.dispatch.mock.calls).toHaveLength(before)
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')

    await current.settleAccepted(running, 'running')
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(current.dispatch.mock.calls[before]![0].executionOptions?.model).toBe('gpt-6.2-sol')
  })

  it('4. Send now replies without waiting on account lookup, then switches and dispatches at handover', async () => {
    let releaseAccount: (home: typeof codexHome) => void = () => {}
    const accountReady = new Promise<typeof codexHome>((resolve) => {
      releaseAccount = resolve
    })
    const current = await createRig({
      hostDeps: { resolveSwitchAccountHome: () => accountReady }
    })
    const running = await current.workingSend()
    const queued = await current.send('Send now on Codex', 'queue-if-active', {
      carried: { model: 'claude-opus-4-8' },
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    }).result
    if (!queued.ok || !('queued' in queued.value)) {
      throw new Error('expected queued card')
    }
    expect(await current.stop()).toMatchObject({ ok: true })
    const before = current.dispatch.mock.calls.length

    const sendNowReply = await current.sendNow(queued.value.queued.messageId)
    expect(sendNowReply).toMatchObject({ ok: true, value: { submission: {} } })
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(current.dispatch.mock.calls).toHaveLength(before)

    releaseAccount(codexHome)
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(current.dispatch.mock.calls[before]![0].executionOptions?.model).toBe('gpt-6.2-sol')
    expect(running).toBeDefined()
  })

  it('5. Send all splits a batch where the target agent changes and switches between runs', async () => {
    const current = await createRig()
    const running = await current.workingSend()
    const batchSends: [string, { agent: 'claude' | 'codex'; options: { model: string } }][] = [
      ['Claude one', { agent: 'claude', options: { model: 'claude-opus-4-8' } }],
      ['Claude two', { agent: 'claude', options: { model: 'claude-opus-4-8' } }],
      ['Codex one', { agent: 'codex', options: { model: 'gpt-6.2-sol' } }],
      ['Codex two', { agent: 'codex', options: { model: 'gpt-6.2-sol' } }]
    ]
    for (const [text, targetSelection] of batchSends) {
      expect(await current.send(text, 'queue-if-active', { targetSelection }).result).toMatchObject(
        { ok: true, value: { queued: {} } }
      )
    }
    expect(await current.stop()).toMatchObject({ ok: true })
    expect(running).toBeDefined()

    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    if (!page.ok || !page.page.queuedMessages?.length) {
      throw new Error('expected published queued cards')
    }
    expect(page.page.queuedMessages[0]!.batchBlock).toBeUndefined()
    const batch = {
      revision: page.page.queuedMessages[0]!.batchRevision!,
      messageIds: page.page.queuedMessages.map((entry) => entry.messageId)
    }
    const clientMessageId = hostTestOperationId()
    const sentAll = await current.host.queuedMessagesSendAll(QUEUED_RIG_CALLER, {
      envelope: {
        ...current.envelope({ batch }, 'agentSession.queuedMessagesSendAll', clientMessageId),
        expectedRuntimeFence: current.store.getConversation(SESSION)!.currentFence
      },
      batch
    })
    expect(sentAll).toMatchObject({ ok: true, value: { clientMessageId } })

    const before = current.dispatch.mock.calls.length
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(dispatchedText(current.dispatch.mock.calls[before]!)).toContain('Claude one')
    expect(dispatchedText(current.dispatch.mock.calls[before]!)).toContain('Claude two')
    expect(dispatchedText(current.dispatch.mock.calls[before]!)).not.toContain('Codex one')

    await current.settleAccepted(current.dispatch.mock.calls[before]![0].clientMessageId, 'batch-1')
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 2))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(await listDividers(current)).toHaveLength(1)
    expect(dispatchedText(current.dispatch.mock.calls[before + 1]!)).toContain('Codex one')
    expect(dispatchedText(current.dispatch.mock.calls[before + 1]!)).toContain('Codex two')
    expect(current.dispatch.mock.calls[before + 1]![0].executionOptions?.model).toBe('gpt-6.2-sol')
  })

  it('6. Retry resends a failed-account card with the same target selection once the account resolves', async () => {
    let signedIn = false
    const onMessageAdmitted = vi.fn()
    const current = await createRig({
      hostDeps: {
        onMessageAdmitted,
        resolveSwitchAccountHome: async () => {
          if (!signedIn) {
            throw new Error('not signed in')
          }
          return codexHome
        }
      }
    })
    const running = await current.workingSend()
    const queued = await current.send('Retry on Codex', 'queue-if-active', {
      carried: { model: 'claude-opus-4-8' },
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    }).result
    if (!queued.ok || !('queued' in queued.value)) {
      throw new Error('expected queued card')
    }
    const cardId = queued.value.queued.messageId
    onMessageAdmitted.mockClear()
    await current.settleAccepted(running, 'running')

    await eventually(async () =>
      expect(await card(current, cardId)).toMatchObject({
        state: 'returned',
        targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
      })
    )
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(await listDividers(current)).toHaveLength(0)
    expect(onMessageAdmitted).not.toHaveBeenCalled()

    const before = current.dispatch.mock.calls.length
    signedIn = true
    expect(await current.sendNow(cardId)).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(await listDividers(current)).toHaveLength(1)
    expect(current.dispatch.mock.calls[before]![0].executionOptions?.model).toBe('gpt-6.2-sol')
    // As for any card, a person's Retry brings no admission notice.
    expect(onMessageAdmitted).not.toHaveBeenCalled()
  })

  it('7. failed start on an idle switch shows on the message, Retry works, and pick-back restores previousHandleChain', async () => {
    const current = await createRig()
    const first = await current.workingSend()
    await appendAssistantReply(current, 'Claude context to carry.', 'turn-1')
    await current.settleAccepted(first, 'first')
    const originalChain = current.store.getRecord(SESSION)!.providerHandleChain
    const before = current.dispatch.mock.calls.length

    current.failNextStart(new AgentSessionAcquisitionRefusal('Not logged in', 'notSignedIn'))
    const sent = await current.send('Start on Codex', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    expect(sent).toMatchObject({ ok: true, value: { submission: {} } })
    const failedId = sent.ok && 'submission' in sent.value ? sent.value.clientMessageId : ''

    await eventually(async () => {
      const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
      expect(page.ok).toBe(true)
      const rejected = page.ok
        ? page.page.submissions.find((s) => s.clientMessageId === failedId)
        : undefined
      expect(rejected).toMatchObject({
        dispatchState: 'rejected',
        reason: "Codex isn't signed in. Run `codex login`."
      })
      expect(await card(current, failedId)).toMatchObject({
        state: 'returned',
        returnedReason: "Codex isn't signed in. Run `codex login`.",
        targetSelection: { agent: 'codex' }
      })
    })
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(await listDividers(current)).toHaveLength(1)
    expect(current.dispatch.mock.calls).toHaveLength(before)

    // Pick back before acceptance restores Claude's native handle chain; dividers are append-only.
    const back = await current.send('Back on Claude', undefined, {
      fence: current.store.getConversation(SESSION)!.currentFence,
      targetSelection: { agent: 'claude' }
    }).result
    expect(back).toMatchObject({ ok: true, value: { submission: {} } })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    const restoredChain = current.store.getRecord(SESSION)!.providerHandleChain
    expect(restoredChain[0]).toEqual(originalChain[0])
    expect(restoredChain.at(-1)?.handle.nativeId).toBe(originalChain[0]!.handle.nativeId)
    expect((await listDividers(current)).map((item) => item.body)).toMatchObject([
      { harnessSwitch: { fromAgent: 'claude', toAgent: 'codex' } },
      { harnessSwitch: { fromAgent: 'codex', toAgent: 'claude' } }
    ])
    await current.settleAccepted(current.dispatch.mock.calls[before]![0].clientMessageId, 'back')

    // Now fail a queued Codex switch start and verify returned-card Retry works.
    const second = await current.workingSend()
    const queued = await current.send('Retry Codex after sign-in', 'queue-if-active', {
      targetSelection: { agent: 'codex' }
    }).result
    if (!queued.ok || !('queued' in queued.value)) {
      throw new Error('expected queued card')
    }
    const queuedCardId = queued.value.queued.messageId
    current.failNextStart(new AgentSessionAcquisitionRefusal('Not logged in', 'notSignedIn'))
    await current.settleAccepted(second, 'second')
    await eventually(async () =>
      expect(await card(current, queuedCardId)).toMatchObject({
        state: 'returned',
        returnedReason: "Codex isn't signed in. Run `codex login`."
      })
    )
    const beforeRetry = current.dispatch.mock.calls.length
    expect(await current.sendNow(queuedCardId)).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(beforeRetry + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(dispatchedText(current.dispatch.mock.calls[beforeRetry]!)).toContain(
      'Claude context to carry.'
    )
  })

  it('8. Pi approval refusal is re-checked at handover and returns the pick as a failed card without switching', async () => {
    const resolveSwitchAccountHome = vi.fn(async () => piHome)
    const baseAgents = claudeAndCodexDeclared()
    const agents = structuredAgentsDeclaringNothing([
      baseAgents.definition('claude')!,
      baseAgents.definition('codex')!,
      { ...baseAgents.definition('codex')!, agent: 'pi' }
    ])
    const current = await createRig({
      hostDeps: { agents, resolveSwitchAccountHome }
    })
    await current.store.replaceSessionOptions({
      sessionId: SESSION,
      fence: current.store.getConversation(SESSION)!.currentFence,
      permissionMode: 'full-access',
      now: 1_700_000_000_000
    })
    const running = await current.workingSend()
    const queued = await current.send('Run on Pi', 'queue-if-active', {
      targetSelection: { agent: 'pi' }
    }).result
    if (!queued.ok || !('queued' in queued.value)) {
      throw new Error('expected queued card')
    }
    const piCardId = queued.value.queued.messageId

    // Tightening permissionMode to 'ask' before handover makes the Pi pick unsafe.
    await current.store.replaceSessionOptions({
      sessionId: SESSION,
      fence: current.store.getConversation(SESSION)!.currentFence,
      permissionMode: 'ask',
      now: 1_700_000_000_001
    })
    await current.settleAccepted(running, 'running')

    await eventually(async () =>
      expect(await card(current, piCardId)).toMatchObject({
        state: 'returned',
        returnedReason: expect.stringContaining("can't ask before it acts")
      })
    )
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(resolveSwitchAccountHome).not.toHaveBeenCalled()
    expect(await listDividers(current)).toHaveLength(0)
  })

  it('9a. crash before switch commit preserves targetSelection on the recovered card and switches on retry', async () => {
    let resolveAccount: ((home: typeof codexHome) => void) | undefined
    let callCount = 0
    const current = await createRig({
      probeOwner: async () => ({ outcome: 'pid-absent' }),
      hostDeps: {
        resolveSwitchAccountHome: () => {
          callCount += 1
          if (callCount === 1) {
            return new Promise<typeof codexHome>((resolve) => {
              resolveAccount = resolve
            })
          }
          return Promise.resolve(codexHome)
        }
      }
    })
    const first = await current.workingSend()
    await current.settleAccepted(first, 'first')

    const sent = await current.send('Switch before crash', undefined, {
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    }).result
    expect(sent).toMatchObject({ ok: true, value: { submission: {} } })
    await eventually(() => expect(callCount).toBe(1))
    expect(resolveAccount).toBeDefined()

    await current.crashRestartHostFromDisk()
    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    expect(page.ok).toBe(true)
    const recoveredId = page.ok ? page.page.queuedMessages?.[0]?.messageId : undefined
    expect(recoveredId).toBeDefined()
    expect(await card(current, recoveredId!)).toMatchObject({
      state: 'waiting',
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    })
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(await listDividers(current)).toHaveLength(0)

    const before = current.dispatch.mock.calls.length
    expect(await current.sendNow(recoveredId!)).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(await listDividers(current)).toHaveLength(1)
    expect(current.dispatch.mock.calls[before]![0].executionOptions?.model).toBe('gpt-6.2-sol')
  })

  it('9b. crash after switch commit keeps the switched provider and single divider and carries handoff on retry', async () => {
    const current = await createRig({
      probeOwner: async () => ({ outcome: 'pid-absent' })
    })
    const first = await current.workingSend()
    await appendAssistantReply(current, 'Claude context before crash.', 'turn-1')
    await current.settleAccepted(first, 'first')

    // Commit switch, then crash before Codex starts/accepts.
    current.failNextStart(new AgentSessionAcquisitionRefusal('temporary', 'notSignedIn'))
    const sent = await current.send('After commit crash', undefined, {
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    }).result
    expect(sent).toMatchObject({ ok: true, value: { submission: {} } })
    const failedId = sent.ok && 'submission' in sent.value ? sent.value.clientMessageId : ''
    await eventually(async () => {
      expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
      expect((await current.submission(failedId))?.dispatchState).toBe('rejected')
    })
    expect(await listDividers(current)).toHaveLength(1)

    await current.crashRestartHostFromDisk()
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(await listDividers(current)).toHaveLength(1)
    expect(current.store.getRecord(SESSION)?.providerHandoff?.contextRequired).toBe(true)

    const before = current.dispatch.mock.calls.length
    const retried = await current.send('Resend after crash', undefined, {
      fence: current.store.getConversation(SESSION)!.currentFence,
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    }).result
    expect(retried).toMatchObject({ ok: true, value: { submission: {} } })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(dispatchedText(current.dispatch.mock.calls[before]!)).toContain(
      'Claude context before crash.'
    )
    expect(await listDividers(current)).toHaveLength(1)
  })

  it('10. gate off drops targetSelection, never switches, and behaves identically to main', async () => {
    gate.released = false
    const resolveSwitchAccountHome = vi.fn(async () => codexHome)
    const onMessageAdmitted = vi.fn()
    const current = await createRig({
      hostDeps: { resolveSwitchAccountHome, onMessageAdmitted }
    })
    const first = await current.workingSend()
    await current.settleAccepted(first, 'first')
    onMessageAdmitted.mockClear()
    const before = current.dispatch.mock.calls.length

    const sent = await current.send('Stay on Claude', undefined, {
      carried: { model: 'claude-opus-4-8' },
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    }).result
    expect(sent).toMatchObject({ ok: true, value: { submission: {} } })
    expect(onMessageAdmitted).toHaveBeenCalledTimes(1)
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(current.dispatch.mock.calls[before]![0].executionOptions?.model).toBe('claude-opus-4-8')
    expect(resolveSwitchAccountHome).not.toHaveBeenCalled()
    expect(await listDividers(current)).toHaveLength(0)
  })

  it('11. the send reply never waits on handover account resolution and announces onMessageAdmitted only at handover', async () => {
    let releaseAccount: (home: typeof codexHome) => void = () => {}
    const accountReady = new Promise<typeof codexHome>((resolve) => {
      releaseAccount = resolve
    })
    const onMessageAdmitted = vi.fn()
    const current = await createRig({
      hostDeps: {
        onMessageAdmitted,
        resolveSwitchAccountHome: () => accountReady
      }
    })
    const first = await current.workingSend()
    await current.settleAccepted(first, 'first')
    onMessageAdmitted.mockClear()
    const before = current.dispatch.mock.calls.length

    // Send resolves immediately while resolveSwitchAccountHome is still unresolved.
    const sent = await current.send('Never wait on reply', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    expect(sent).toMatchObject({ ok: true, value: { submission: {} } })
    expect(onMessageAdmitted).not.toHaveBeenCalled()
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(current.dispatch.mock.calls).toHaveLength(before)

    releaseAccount(codexHome)
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(onMessageAdmitted).toHaveBeenCalledTimes(1)
  })

  it('12. Send all keeps later agent-split runs waiting if Run 0 fails instead of executing out of order', async () => {
    const current = await createRig()
    const running = await current.workingSend()
    await queueClaudeThenCodex(current)
    const initial = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    const ids = initial.ok
      ? initial.page.queuedMessages!.slice(-2).map((item) => item.messageId)
      : []
    expect(await current.stop()).toMatchObject({ ok: true })
    expect(running).toBeDefined()

    const before = current.dispatch.mock.calls.length
    await sendAllWithRun0Failing(current)

    await eventually(() =>
      expect(
        current.host.collaboratorsForTests().conversationDelivery.loop.isRunning(SESSION)
      ).toBe(false)
    )
    expect(current.dispatch.mock.calls).toHaveLength(before)
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    const afterFail = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    expect(afterFail.ok).toBe(true)
    expect(afterFail.ok ? afterFail.page.queuePause : null).not.toBeNull()
    const waitingCodex = afterFail.ok
      ? afterFail.page.queuedMessages?.find(
          (entry) =>
            entry.state === 'waiting' &&
            entry.body.blocks.some((b) => b.type === 'text' && b.text.includes('Codex one'))
        )
      : undefined
    expect(waitingCodex).toBeDefined()
    expect(ids).toHaveLength(2)
    for (const id of ids) {
      expect(await current.host.sendAnswer(SESSION, id)).toEqual({ kind: 'waiting' })
    }
    expect(await card(current, waitingCodex!.messageId)).toMatchObject({
      state: 'waiting',
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    })
    const retry = hostTestOperationId()
    expect(await current.sendNow(waitingCodex!.messageId, retry)).toMatchObject({ ok: true })
    await eventually(() => expect(current.store.getRecord(SESSION)?.provider).toBe('codex'))
    await eventually(async () =>
      expect(await card(current, waitingCodex!.messageId)).toMatchObject({
        state: 'dispatched',
        consumedAs: retry
      })
    )
    await current.settleAccepted(retry, 'split-retry')
    await eventually(async () => {
      for (const id of ids) {
        expect(await current.host.sendAnswer(SESSION, id)).toEqual({ kind: 'accepted' })
      }
    })
  })

  // A restart's hold may later be released, so a later part it already covers is still recorded
  // as held for the person.
  it('13. Send all records later agent-split runs as held when a restart already holds them', async () => {
    const current = await createRig()
    await current.workingSend()
    await queueClaudeThenCodex(current)
    await current.restartHostProcess()
    await eventually(async () =>
      expect(await current.queuePause()).toEqual({ reason: 'restarted' })
    )
    expect(savedHeldSequence(current)).toBe(0)

    await sendAllWithRun0Failing(current)

    await current.host.flushAllStreamedEvents()
    expect(savedHeldSequence(current)).toBeGreaterThan(0)
  })
})

async function queueClaudeThenCodex(current: QueuedMessageTestRig): Promise<void> {
  const sends: [string, { agent: 'claude' | 'codex'; options?: { model: string } }][] = [
    ['Claude one', { agent: 'claude' }],
    ['Claude two', { agent: 'claude' }],
    ['Codex one', { agent: 'codex', options: { model: 'gpt-6.2-sol' } }],
    ['Codex two', { agent: 'codex', options: { model: 'gpt-6.2-sol' } }]
  ]
  for (const [text, targetSelection] of sends) {
    expect(await current.send(text, 'queue-if-active', { targetSelection }).result).toMatchObject({
      ok: true,
      value: { queued: {} }
    })
  }
}

async function sendAllWithRun0Failing(current: QueuedMessageTestRig): Promise<void> {
  const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
  if (!page.ok || !page.page.queuedMessages?.length) {
    throw new Error('expected published queued cards')
  }
  const batch = {
    revision: page.page.queuedMessages[0]!.batchRevision!,
    messageIds: page.page.queuedMessages.map((entry) => entry.messageId)
  }
  current.failNextStart(new AgentSessionAcquisitionRefusal('Claude offline', 'notSignedIn'))
  const clientMessageId = hostTestOperationId()
  const sentAll = await current.host.queuedMessagesSendAll(QUEUED_RIG_CALLER, {
    envelope: {
      ...current.envelope({ batch }, 'agentSession.queuedMessagesSendAll', clientMessageId),
      expectedRuntimeFence: current.store.getConversation(SESSION)!.currentFence
    },
    batch
  })
  expect(sentAll).toMatchObject({ ok: true, value: { clientMessageId } })
}

/** The saved held boundary, read through a separate read-only connection. */
function savedHeldSequence(current: QueuedMessageTestRig): number {
  const db = new Database(journalDomainDatabasePath(current.root), { readonly: true })
  try {
    const row = db
      .prepare('SELECT queue_held_sequence AS held FROM journal_chat_state WHERE session_id=?')
      .get(SESSION)
    return Number(row?.held ?? 0)
  } finally {
    db.close()
  }
}
