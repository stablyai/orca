import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { AgentSessionAcquisitionRefusal } from '../../providers/structured-agent-session-adapter-errors'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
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

async function createRig(overrides: Parameters<typeof createQueuedMessageTestRig>[0] = {}) {
  const { hostDeps, ...rest } = overrides
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    probeOwner: async () => ({ outcome: 'pid-absent' }),
    ...rest,
    hostDeps: {
      isProviderSwitchReleased: () => gate.released,
      resolveSwitchAccountHome: async (agent) => (agent === 'codex' ? codexHome : claudeHome),
      ...hostDeps
    }
  })
  return rig
}

async function appendReply(
  current: QueuedMessageTestRig,
  provider: 'claude' | 'codex',
  text: string,
  turnId: string
) {
  current
    .providerEvents()
    .appendItem(
      provider === 'claude'
        ? { provider: 'claude', sessionId: THREAD, uuid: `${turnId}-reply` }
        : { provider: 'codex', threadId: THREAD, turnId, ordinal: 1 },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await current.host.flushStreamedEvents(SESSION)
}

const listDividers = async (current: QueuedMessageTestRig) => {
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
const waitLoopIdle = (current: QueuedMessageTestRig) =>
  eventually(() =>
    expect(current.host.collaboratorsForTests().conversationDelivery.loop.isRunning(SESSION)).toBe(
      false
    )
  )

const card = (current: QueuedMessageTestRig, messageId: string) =>
  current.host.collaboratorsForTests().sessions.get(SESSION)!.journal.queuedMessages.get(messageId)

const sendSwitch = (c: QueuedMessageTestRig, text: string, agent: 'claude' | 'codex') =>
  c.send(text, undefined, {
    fence: c.store.getConversation(SESSION)!.currentFence,
    targetSelection: { agent }
  }).result

describe('single-owner provider switch invariants', () => {
  it('delivers exactly one admission notice per claimed card when provider already matches at ready and after stop/wake', async () => {
    const onMessageAdmitted = vi.fn()
    const current = await createRig({ hostDeps: { onMessageAdmitted } })
    const running = await current.workingSend()
    const q1 = await current.send('First Codex card', 'queue-if-active', {
      targetSelection: { agent: 'codex' }
    }).result
    const q2 = await current.send('Stopped then woken', 'queue-if-active', {
      targetSelection: { agent: 'codex' }
    }).result
    if (!q1.ok || !('queued' in q1.value) || !q2.ok || !('queued' in q2.value)) {
      throw new Error('expected queued cards')
    }
    const card2Id = q2.value.queued.messageId
    onMessageAdmitted.mockClear()

    // Switch provider between claim and ready so switchForSubmission returns 'ready' early.
    const collab = current.host.collaboratorsForTests()
    const loop = collab.conversationDelivery.loop
    const origWake = loop.wake.bind(loop)
    let intercepted = false
    vi.spyOn(loop, 'wake').mockImplementation((id) => {
      if (!intercepted && id === SESSION) {
        intercepted = true
        void collab.serialize(id, async () => {
          await collab.lifetime.stopAgent(id, { cause: 'evict', resting: true })
          await current.store.updateRecord(id, {
            kind: 'commit-provider-switch',
            commit: { provider: 'codex', accountHome: codexHome, now: Date.now() }
          })
          void origWake(id)
        })
        return Promise.resolve()
      }
      return origWake(id)
    })

    await current.settleAccepted(running, 'running')
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(2))
    expect(onMessageAdmitted).toHaveBeenCalledTimes(1)
    expect(onMessageAdmitted.mock.calls[0]![0]).toMatchObject({
      sessionId: SESSION,
      clientMessageId: current.dispatch.mock.calls[1]![0].clientMessageId
    })
    // Stop card2 before handover, then wake with Send now -> exactly one admission notice.
    onMessageAdmitted.mockClear()
    const releaseStart = current.holdNextStart()
    await collab.serialize(SESSION, () =>
      collab.lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
    )
    await current.settleAccepted(current.dispatch.mock.calls[1]![0].clientMessageId, 'codex-1')
    await eventually(async () =>
      expect(await card(current, card2Id)).toMatchObject({ state: 'dispatched' })
    )
    expect(await current.stop()).toMatchObject({ ok: true })
    releaseStart()
    await waitLoopIdle(current)
    expect(onMessageAdmitted).not.toHaveBeenCalled()
    const before = current.dispatch.mock.calls.length
    expect(await current.sendNow(card2Id)).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(onMessageAdmitted).toHaveBeenCalledTimes(1)
  })

  it('keeps switch-back divider across mid-commit crash, retracts atomically on commit, and promotes accepted dividers to journal', async () => {
    const current = await createRig()
    const first = await current.workingSend()
    await appendReply(current, 'claude', 'History on Claude.', 'turn-1')
    await current.settleAccepted(first, 'first')

    // Unaccepted switch Claude -> Codex: divider lives on record.providerHandoff and survives restart.
    current.failNextStart(new AgentSessionAcquisitionRefusal('Codex offline', 'notSignedIn'))
    expect(
      await current.send('Try Codex', undefined, { targetSelection: { agent: 'codex' } }).result
    ).toMatchObject({ ok: true })
    await eventually(async () => expect(await listDividers(current)).toHaveLength(1))
    await waitLoopIdle(current)
    await current.crashRestartHostFromDisk()
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(await listDividers(current)).toHaveLength(1)

    // Crash before record commit on switch-back: provider stays codex and divider is NOT lost.
    const origUpdate = current.store.updateRecord.bind(current.store)
    let failOnce = true
    vi.spyOn(current.store, 'updateRecord').mockImplementation(async (sessionId, command) => {
      if (failOnce && command.kind === 'commit-provider-switch') {
        failOnce = false
        throw new Error('simulated crash before record commit')
      }
      return origUpdate(sessionId, command)
    })
    expect(await sendSwitch(current, 'Back to Claude (crashes)', 'claude')).toMatchObject({
      ok: true
    })
    await eventually(() => expect(failOnce).toBe(false))
    await waitLoopIdle(current)
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(await listDividers(current)).toHaveLength(1)
    // Clean switch-back retracts divider immediately (live subscriber + reopen).
    await current.crashRestartHostFromDisk()
    const dividerItemId = (await listDividers(current))[0]!.itemId
    const removedIds: string[] = []
    const unsub = await current.host.subscribe({
      id: 'live-sub',
      sessionId: SESSION,
      emit: (e) => e.type === 'batch' && void removedIds.push(...e.batch.removedItemIds)
    })
    const before = current.dispatch.mock.calls.length
    expect(await sendSwitch(current, 'Back cleanly', 'claude')).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(await listDividers(current)).toHaveLength(0)
    await eventually(() => expect(removedIds).toContain(dividerItemId))
    unsub()
    await current.crashRestartHostFromDisk()
    expect(await listDividers(current)).toHaveLength(0)
    // Accepted switch promotes divider into journal on crash recovery and keeps both on next switch-back.
    const origUpdate2 = current.store.updateRecord.bind(current.store)
    vi.spyOn(current.store, 'updateRecord').mockImplementation(async (sessionId, command) =>
      command.kind === 'clear-provider-handoff'
        ? current.store.getRecord(sessionId)!
        : origUpdate2(sessionId, command)
    )
    const beforeCodex = current.dispatch.mock.calls.length
    expect(await sendSwitch(current, 'Run on Codex', 'codex')).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(beforeCodex + 1))
    await appendReply(current, 'codex', 'Reply from Codex.', 'turn-2')
    await current.settleAccepted(current.dispatch.mock.calls[beforeCodex]![0].clientMessageId, 'cx')
    expect(current.store.getRecord(SESSION)?.providerHandoff).toBeDefined()
    await current.crashRestartHostFromDisk()
    const beforeBack = current.dispatch.mock.calls.length
    expect(await sendSwitch(current, 'Now back to Claude', 'claude')).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(beforeBack + 1))
    await current.settleAccepted(current.dispatch.mock.calls[beforeBack]![0].clientMessageId, 'cl')
    expect(current.store.getRecord(SESSION)?.providerHandoff).toBeUndefined()
    expect((await listDividers(current)).map((item) => item.body)).toMatchObject([
      { kind: 'status', harnessSwitch: { fromAgent: 'claude', toAgent: 'codex' } },
      { kind: 'status', harnessSwitch: { fromAgent: 'codex', toAgent: 'claude' } }
    ])
  })

  it('resolves accountHome at enqueue, skips lookups for replays, and preserves busy Send-now retry home', async () => {
    let failLookup = false
    const resolveSwitchAccountHome = vi.fn(async (agent: string) => {
      if (failLookup) {
        throw new Error('offline')
      }
      return agent === 'codex' ? codexHome : claudeHome
    })
    const current = await createRig({ hostDeps: { resolveSwitchAccountHome } })
    const running = await current.workingSend()
    resolveSwitchAccountHome.mockClear()

    // Normal enqueue resolves once and dispatch makes zero lookups.
    const sent = current.send('Queued Codex', 'queue-if-active', {
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    })
    const queued = await sent.result
    if (!queued.ok || !('queued' in queued.value)) {
      throw new Error('expected queued card')
    }
    expect(resolveSwitchAccountHome).toHaveBeenCalledTimes(1)
    expect(await card(current, queued.value.queued.messageId)).toMatchObject({
      targetSelection: { agent: 'codex', accountHome: codexHome }
    })

    // Replaying the same clientOperationId makes zero account lookups.
    resolveSwitchAccountHome.mockClear()
    const queuedCard = (await card(current, queued.value.queued.messageId))!
    await current.host.send(QUEUED_RIG_CALLER, {
      envelope: {
        sessionId: SESSION,
        clientOperationId: sent.id,
        expectedRuntimeFence: current.store.getConversation(SESSION)!.currentFence,
        payloadFingerprint: queuedCard.fingerprint
      },
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Queued Codex' }] },
      delivery: 'queue-if-active',
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    })
    expect(resolveSwitchAccountHome).not.toHaveBeenCalled()
    // Enqueue while offline, restore account, press Send now while active -> busy wait retains home.
    failLookup = true
    const off = await current.send('Offline card', 'queue-if-active', {
      targetSelection: { agent: 'codex' }
    }).result
    if (!off.ok || !('queued' in off.value)) {
      throw new Error('expected offline card')
    }
    failLookup = false
    resolveSwitchAccountHome.mockClear()
    expect(await current.sendNow(off.value.queued.messageId)).toMatchObject({ ok: true })
    expect(resolveSwitchAccountHome).toHaveBeenCalledTimes(1)
    resolveSwitchAccountHome.mockClear()
    await current.settleAccepted(running, 'running')
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(2))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(resolveSwitchAccountHome).not.toHaveBeenCalled()
  })

  it('keeps switching-off behavior identical to main with zero account lookups or dividers', async () => {
    gate.released = false
    const resolveSwitchAccountHome = vi.fn(async () => codexHome)
    const onMessageAdmitted = vi.fn()
    const current = await createRig({ hostDeps: { resolveSwitchAccountHome, onMessageAdmitted } })
    const running = await current.workingSend()
    onMessageAdmitted.mockClear()

    const queued = await current.send('Gate-off pick', 'queue-if-active', {
      carried: { model: 'claude-opus-4-8' },
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    }).result
    expect(queued).toMatchObject({ ok: true, value: { queued: {} } })
    expect(resolveSwitchAccountHome).not.toHaveBeenCalled()
    await current.settleAccepted(running, 'running')
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(2))
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(current.dispatch.mock.calls[1]![0].executionOptions?.model).toBe('claude-opus-4-8')
    expect(onMessageAdmitted).toHaveBeenCalledTimes(1)
    expect(await listDividers(current)).toEqual([])
  })
})
