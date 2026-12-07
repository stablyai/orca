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

async function appendAssistantReply(
  current: QueuedMessageTestRig,
  provider: 'claude' | 'codex',
  text: string,
  turnId: string
): Promise<void> {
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

function card(current: QueuedMessageTestRig, messageId: string) {
  return current.host
    .collaboratorsForTests()
    .sessions.get(SESSION)!
    .journal.queuedMessages.get(messageId)
}

describe('single-owner provider switch invariants', () => {
  it('delivers exactly one admission notice per claimed card including when provider already matches at ready and after stop/wake', async () => {
    const onMessageAdmitted = vi.fn()
    const current = await createRig({ hostDeps: { onMessageAdmitted } })

    const running = await current.workingSend()
    // Queue a Codex card, then simulate the provider already switching to Codex between claim and ready.
    const queued1 = await current.send('First Codex card', 'queue-if-active', {
      targetSelection: { agent: 'codex' }
    }).result
    const queued2 = await current.send('Stopped then woken Codex card', 'queue-if-active', {
      targetSelection: { agent: 'codex' }
    }).result
    if (
      !queued1.ok ||
      !('queued' in queued1.value) ||
      !queued2.ok ||
      !('queued' in queued2.value)
    ) {
      throw new Error('expected queued cards')
    }
    const card2Id = queued2.value.queued.messageId
    onMessageAdmitted.mockClear()

    // Commit provider switch before the delivery loop's switchForSubmission runs for queued1:
    // claim sees claude != codex, then switchForSubmission sees provider === codex ('ready' early).
    const collab = current.host.collaboratorsForTests()
    const deliveryLoop = collab.conversationDelivery.loop
    const origWake = deliveryLoop.wake.bind(deliveryLoop)
    let intercepted = false
    vi.spyOn(deliveryLoop, 'wake').mockImplementation((sessionId) => {
      if (!intercepted && sessionId === SESSION) {
        intercepted = true
        void collab.serialize(sessionId, async () => {
          await collab.lifetime.stopAgent(sessionId, { cause: 'evict', resting: true })
          await current.store.updateRecord(sessionId, {
            kind: 'commit-provider-switch',
            commit: { provider: 'codex', accountHome: codexHome, now: Date.now() }
          })
          void origWake(sessionId)
        })
        return Promise.resolve()
      }
      return origWake(sessionId)
    })

    await current.settleAccepted(running, 'running')
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(2))
    expect(onMessageAdmitted).toHaveBeenCalledTimes(1)
    expect(onMessageAdmitted.mock.calls[0]![0]).toMatchObject({
      sessionId: SESSION,
      clientMessageId: current.dispatch.mock.calls[1]![0].clientMessageId
    })

    // Now test a card that is stopped before handover and then woken with Send now.
    onMessageAdmitted.mockClear()
    const releaseStart = current.holdNextStart()
    await collab.serialize(SESSION, () =>
      collab.lifetime.stopAgent(SESSION, { cause: 'evict', resting: true })
    )
    await current.settleAccepted(current.dispatch.mock.calls[1]![0].clientMessageId, 'codex-1')
    // Wait until card2 is claimed and paused on start, then Stop before handover.
    await eventually(async () =>
      expect(await card(current, card2Id)).toMatchObject({ state: 'dispatched' })
    )
    expect(await current.stop()).toMatchObject({ ok: true })
    releaseStart()
    await eventually(() =>
      expect(
        current.host.collaboratorsForTests().conversationDelivery.loop.isRunning(SESSION)
      ).toBe(false)
    )
    expect(onMessageAdmitted).not.toHaveBeenCalled()

    // Wake via Send now: card2 gets handed to the child and receives exactly one admission notice.
    const before = current.dispatch.mock.calls.length
    expect(await current.sendNow(card2Id)).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(onMessageAdmitted).toHaveBeenCalledTimes(1)
    expect(onMessageAdmitted.mock.calls[0]![0]).toMatchObject({
      sessionId: SESSION,
      clientMessageId: current.dispatch.mock.calls[before]![0].clientMessageId
    })
  })

  it('keeps the divider intact if switch-back fails before record commit, and removes it atomically on commit and after crash/reopen', async () => {
    const current = await createRig()
    const first = await current.workingSend()
    await appendAssistantReply(current, 'claude', 'History on Claude.', 'turn-1')
    await current.settleAccepted(first, 'first')

    // Switch Claude -> Codex, fail Codex start so handoff remains unaccepted.
    current.failNextStart(new AgentSessionAcquisitionRefusal('Codex offline', 'notSignedIn'))
    const toCodex = await current.send('Try Codex', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    expect(toCodex).toMatchObject({ ok: true })
    await eventually(async () => expect(await listDividers(current)).toHaveLength(1))
    await eventually(() =>
      expect(
        current.host.collaboratorsForTests().conversationDelivery.loop.isRunning(SESSION)
      ).toBe(false)
    )

    // Crash and reopen right after switch commit: divider must persist.
    await current.crashRestartHostFromDisk()
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(await listDividers(current)).toHaveLength(1)

    // Inject a failure on updateRecord during switch-back (simulating crash before record commit).
    const origUpdate = current.store.updateRecord.bind(current.store)
    let failSwitchBackOnce = true
    vi.spyOn(current.store, 'updateRecord').mockImplementation(async (sessionId, command) => {
      if (failSwitchBackOnce && command.kind === 'commit-provider-switch') {
        failSwitchBackOnce = false
        throw new Error('simulated crash before record commit')
      }
      return origUpdate(sessionId, command)
    })

    const failedBack = await current.send('Back to Claude (crashes)', undefined, {
      fence: current.store.getConversation(SESSION)!.currentFence,
      targetSelection: { agent: 'claude' }
    }).result
    expect(failedBack).toMatchObject({ ok: true })
    await eventually(() => expect(failSwitchBackOnce).toBe(false))
    await eventually(() =>
      expect(
        current.host.collaboratorsForTests().conversationDelivery.loop.isRunning(SESSION)
      ).toBe(false)
    )

    // Because switch-back failed before updateRecord, provider is still codex AND the divider MUST NOT be lost!
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(await listDividers(current)).toHaveLength(1)

    // Reopen after that aborted switch-back: still codex, still 1 divider.
    await current.crashRestartHostFromDisk()
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    const persistedDividers = await listDividers(current)
    expect(persistedDividers).toHaveLength(1)
    const dividerItemId = persistedDividers[0]!.itemId

    // Now switch back cleanly: divider disappears immediately (including for live subscribers) and stays gone after crash/reopen.
    const liveEvents: { items?: { itemId: string }[]; removedItemIds?: string[] }[] = []
    const unsubscribe = await current.host.subscribe({
      id: 'live-sub',
      sessionId: SESSION,
      emit: (event) => {
        if (event.type === 'batch') {
          liveEvents.push({
            items: event.batch.items.map((item) => ({ itemId: item.itemId })),
            removedItemIds: event.batch.removedItemIds
          })
        }
      }
    })
    const before = current.dispatch.mock.calls.length
    const back = await current.send('Back to Claude cleanly', undefined, {
      fence: current.store.getConversation(SESSION)!.currentFence,
      targetSelection: { agent: 'claude' }
    }).result
    expect(back).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(await listDividers(current)).toHaveLength(0)
    await eventually(() =>
      expect(liveEvents.some((entry) => entry.removedItemIds?.includes(dividerItemId))).toBe(true)
    )
    unsubscribe()

    await current.crashRestartHostFromDisk()
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(await listDividers(current)).toHaveLength(0)
  })

  it('keeps both dividers when a switch turn was accepted before a crash left providerHandoff uncleared', async () => {
    const current = await createRig()
    const first = await current.workingSend()
    await appendAssistantReply(current, 'claude', 'History on Claude.', 'turn-1')
    await current.settleAccepted(first, 'first')

    // Prevent clearProviderHandoff from running (simulates crash between provider acceptance and clearProviderHandoff).
    const origUpdate = current.store.updateRecord.bind(current.store)
    vi.spyOn(current.store, 'updateRecord').mockImplementation(async (sessionId, command) => {
      if (command.kind === 'clear-provider-handoff') {
        return current.store.getRecord(sessionId)!
      }
      return origUpdate(sessionId, command)
    })

    const toCodex = await current.send('Run on Codex', undefined, {
      targetSelection: { agent: 'codex' }
    }).result
    expect(toCodex).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(2))
    const codexMsgId = current.dispatch.mock.calls[1]![0].clientMessageId
    await appendAssistantReply(current, 'codex', 'Reply from Codex.', 'turn-2')
    await current.settleAccepted(codexMsgId, 'codex-2')
    expect(current.store.getRecord(SESSION)?.providerHandoff).toBeDefined()

    // Reopen from disk and switch back to Claude: both dividers must remain (not retracted).
    await current.crashRestartHostFromDisk()
    const before = current.dispatch.mock.calls.length
    const back = await current.send('Now back to Claude', undefined, {
      fence: current.store.getConversation(SESSION)!.currentFence,
      targetSelection: { agent: 'claude' }
    }).result
    expect(back).toMatchObject({ ok: true })
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
    const dividers = await listDividers(current)
    expect(dividers).toHaveLength(2)
    expect(dividers.map((item) => item.body)).toMatchObject([
      { kind: 'status', harnessSwitch: { fromAgent: 'claude', toAgent: 'codex' } },
      { kind: 'status', harnessSwitch: { fromAgent: 'codex', toAgent: 'claude' } }
    ])

    await current.crashRestartHostFromDisk()
    expect(await listDividers(current)).toHaveLength(2)
  })

  it('resolves accountHome at enqueue, stores it on the card, and makes zero account lookups at dispatch', async () => {
    const resolveSwitchAccountHome = vi.fn(async (agent: string) =>
      agent === 'codex' ? codexHome : claudeHome
    )
    const current = await createRig({ hostDeps: { resolveSwitchAccountHome } })

    const running = await current.workingSend()
    resolveSwitchAccountHome.mockClear()

    const queued = await current.send('Queued Codex with stored accountHome', 'queue-if-active', {
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    }).result
    if (!queued.ok || !('queued' in queued.value)) {
      throw new Error('expected queued card')
    }
    expect(resolveSwitchAccountHome).toHaveBeenCalledTimes(1)
    expect(await card(current, queued.value.queued.messageId)).toMatchObject({
      state: 'waiting',
      targetSelection: {
        agent: 'codex',
        options: { model: 'gpt-6.2-sol' },
        accountHome: codexHome
      }
    })

    // Dispatch must make zero account lookups.
    resolveSwitchAccountHome.mockClear()
    await current.settleAccepted(running, 'running')
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(2))
    expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
    expect(current.store.getRecord(SESSION)?.accountHome).toEqual(codexHome)
    expect(resolveSwitchAccountHome).not.toHaveBeenCalled()
  })

  it('keeps switching-off behavior identical to main with no account lookups, no dividers, and immediate admission notice', async () => {
    gate.released = false
    const resolveSwitchAccountHome = vi.fn(async () => codexHome)
    const onMessageAdmitted = vi.fn()
    const current = await createRig({ hostDeps: { resolveSwitchAccountHome, onMessageAdmitted } })

    const running = await current.workingSend()
    onMessageAdmitted.mockClear()

    const queued = await current.send('Gate-off queued pick', 'queue-if-active', {
      carried: { model: 'claude-opus-4-8' },
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    }).result
    expect(queued).toMatchObject({ ok: true, value: { queued: {} } })
    expect(resolveSwitchAccountHome).not.toHaveBeenCalled()
    if (queued.ok && 'queued' in queued.value) {
      expect((await card(current, queued.value.queued.messageId))?.targetSelection).toBeUndefined()
    }

    await current.settleAccepted(running, 'running')
    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(2))
    expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
    expect(current.dispatch.mock.calls[1]![0].executionOptions?.model).toBe('claude-opus-4-8')
    expect(onMessageAdmitted).toHaveBeenCalledTimes(1)
    expect(resolveSwitchAccountHome).not.toHaveBeenCalled()
    expect(await listDividers(current)).toEqual([])
  })
})
