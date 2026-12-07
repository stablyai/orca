import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { AgentSessionAcquisitionRefusal } from '../../providers/structured-agent-session-adapter-errors'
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
const piHome = { variable: 'PI_CODING_AGENT_DIR', path: '/private-fixture/pi' } as const

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  gate.released = true
  vi.restoreAllMocks()
  await rig?.dispose()
  rig = undefined
})

async function createRig(overrides: Parameters<typeof createQueuedMessageTestRig>[0] = {}) {
  const { hostDeps, ...rest } = overrides
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    ...rest,
    hostDeps: {
      isProviderSwitchReleased: () => gate.released,
      resolveSwitchAccountHome: async (a) =>
        a === 'codex' ? codexHome : a === 'pi' ? piHome : claudeHome,
      ...hostDeps
    }
  })
  return rig
}

async function appendAssistantReply(c: QueuedMessageTestRig, text: string, turnId: string) {
  c.providerEvents().appendItem(
    { provider: 'claude', sessionId: THREAD, uuid: `${turnId}-reply` },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
    { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await c.host.flushStreamedEvents(SESSION)
}

async function listDividers(c: QueuedMessageTestRig) {
  const page = await c.host.history({ sessionId: SESSION, direction: 'tail' })
  if (!page.ok) {
    throw new Error('history refused')
  }
  return page.page.items.filter(
    (i) =>
      i.body.kind === 'status' &&
      i.body.presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
  )
}

function dispatchedText(call: Parameters<QueuedMessageTestRig['dispatch']>): string {
  return call[0].body.blocks
    .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
}

const card = (c: QueuedMessageTestRig, id: string) =>
  c.host.collaboratorsForTests().sessions.get(SESSION)!.journal.queuedMessages.get(id)

const waitIdle = (c: QueuedMessageTestRig) =>
  eventually(() =>
    expect(c.host.collaboratorsForTests().conversationDelivery.loop.isRunning(SESSION)).toBe(false)
  )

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
    const firstCodex = current.dispatch.mock.calls[before]!
    expect(dispatchedText(firstCodex)).toContain('Claude inspected auth.ts.')
    expect(dispatchedText(firstCodex)).toContain('Continue on Codex')
    expect(firstCodex[0].executionOptions?.model).toBe('gpt-6.2-sol')
    await current.settleAccepted(firstCodex[0].clientMessageId, 'codex-1')
    expect(current.store.getRecord(SESSION)?.providerHandoff).toBeUndefined()
    const fence = current.store.getConversation(SESSION)!.currentFence
    const followUp = await current.send('Second Codex turn', undefined, {
      fence,
      targetSelection: { agent: 'codex' }
    }).result
    expect(followUp).toMatchObject({ ok: true, value: { submission: {} } })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 2))
    const secondCodex = current.dispatch.mock.calls[before + 1]!
    expect(dispatchedText(secondCodex)).not.toContain('Claude inspected auth.ts.')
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
    const { promise: accountReady, resolve: releaseAccount } =
      Promise.withResolvers<typeof codexHome>()
    const current = await createRig({ hostDeps: { resolveSwitchAccountHome: () => accountReady } })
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
    expect(onMessageAdmitted).toHaveBeenCalledTimes(1)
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

    // Pick back before acceptance restores Claude's native handle chain and tombstones the divider.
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
    expect(await listDividers(current)).toHaveLength(0)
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
    const current = await createRig({
      hostDeps: { resolveSwitchAccountHome }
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
    await eventually(() => expect(current.store.getRecord(SESSION)?.provider).toBe('codex'))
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

  it('announces onMessageAdmitted once when a claimed switch card becomes ready after the provider already matches', async () => {
    const { promise: acct, resolve: release } = Promise.withResolvers<typeof codexHome>()
    const onMessageAdmitted = vi.fn()
    const c = await createRig({
      hostDeps: { onMessageAdmitted, resolveSwitchAccountHome: () => acct }
    })
    const run = await c.workingSend()
    await c.send('For Codex', 'queue-if-active', { targetSelection: { agent: 'codex' } }).result
    onMessageAdmitted.mockClear()
    const before = c.dispatch.mock.calls.length
    await c.settleAccepted(run, 'running')
    await waitIdle(c)
    expect(onMessageAdmitted).not.toHaveBeenCalled()
    let switched = false
    const orig = c.store.updateRecord.bind(c.store)
    vi.spyOn(c.store, 'updateRecord').mockImplementation(async (id, cmd) => {
      const res = await orig(id, cmd)
      const cur = c.store.getRecord(id)
      if (!switched && cur?.lease.claimStatus === 'released' && cur.provider === 'claude') {
        switched = true
        const commit = {
          provider: 'codex' as const,
          accountHome: codexHome,
          switchBoundaryOperationId: 'ext',
          now: 1
        }
        await orig(id, { kind: 'commit-provider-switch', commit })
      }
      return res
    })
    release(codexHome)
    await eventually(() => expect(c.dispatch.mock.calls).toHaveLength(before + 1))
    expect(switched).toBe(true)
    expect(onMessageAdmitted).toHaveBeenCalledTimes(1)
  })

  it('keeps the unaccepted switch divider intact when updateRecord fails during switch-back', async () => {
    const c = await createRig()
    const first = await c.workingSend()
    await appendAssistantReply(c, 'History on Claude.', 'turn-1')
    await c.settleAccepted(first, 'first')
    c.failNextStart(new AgentSessionAcquisitionRefusal('Codex offline', 'notSignedIn'))
    await c.send('Try Codex', undefined, { targetSelection: { agent: 'codex' } }).result
    await eventually(async () => expect(await listDividers(c)).toHaveLength(1))
    await waitIdle(c)
    let dividersAtWrite = -1
    const orig = c.store.updateRecord.bind(c.store)
    vi.spyOn(c.store, 'updateRecord').mockImplementation(async (id, cmd) => {
      if (cmd.kind === 'commit-provider-switch') {
        dividersAtWrite = (await listDividers(c)).length
        throw new Error('db write failed')
      }
      return orig(id, cmd)
    })
    const fence = c.store.getConversation(SESSION)!.currentFence
    await c.send('Back on Claude', undefined, { fence, targetSelection: { agent: 'claude' } })
      .result
    await eventually(() => expect(dividersAtWrite).not.toBe(-1))
    expect(dividersAtWrite).toBe(1)
    expect(c.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(await listDividers(c)).toHaveLength(1)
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
})
