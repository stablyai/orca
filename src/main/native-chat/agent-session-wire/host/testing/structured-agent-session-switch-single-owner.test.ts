import { afterEach, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { closeStructuredAgentSessionHandovers } from '../../delivery/structured-agent-session-handing-over'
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

async function createRig(hostDeps: Record<string, unknown> = {}): Promise<QueuedMessageTestRig> {
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    probeOwner: async () => ({ outcome: 'pid-absent' }),
    hostDeps: {
      isProviderSwitchReleased: () => gate.released,
      resolveSwitchAccountHome: async (agent: string) =>
        agent === 'codex' ? codexHome : claudeHome,
      ...hostDeps
    }
  })
  return rig
}

async function dividers(current: QueuedMessageTestRig) {
  const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
  if (!page.ok) {
    throw new Error('history refused')
  }
  return page.page.items
    .filter(
      (item) =>
        item.body.kind === 'status' &&
        item.body.presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
    )
    .map((item) => (item.body.kind === 'status' ? item.body.harnessSwitch : undefined))
}

/** The host dies right after the record commits a switch, before the journal hears of it. */
function dieAfterSwitchCommit(current: QueuedMessageTestRig) {
  const update = current.store.updateRecord.bind(current.store)
  return vi.spyOn(current.store, 'updateRecord').mockImplementation(async (id, command) => {
    const updated = await update(id, command)
    return command.kind === 'commit-provider-switch' ? new Promise(() => {}) : updated
  })
}

async function switchAndDie(current: QueuedMessageTestRig, agent: 'claude' | 'codex') {
  const dying = dieAfterSwitchCommit(current)
  const sent = await current.send(`On ${agent}`, undefined, { targetSelection: { agent } }).result
  expect(sent).toMatchObject({ ok: true })
  await eventually(() => expect(current.store.getRecord(SESSION)?.provider).toBe(agent))
  dying.mockRestore()
  await current.crashRestartHostFromDisk()
}

async function sendRecoveredCard(current: QueuedMessageTestRig): Promise<string> {
  const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
  const messageId = page.ok ? page.page.queuedMessages?.[0]?.messageId : undefined
  const before = current.dispatch.mock.calls.length
  expect(await current.sendNow(messageId!)).toMatchObject({ ok: true })
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
  return current.dispatch.mock.calls[before]![0].clientMessageId
}

it('switch and switch-back keep both dividers when the host dies between the record and journal writes', async () => {
  const current = await createRig()
  const first = await current.workingSend()
  current
    .providerEvents()
    .appendItem(
      { provider: 'claude', sessionId: THREAD, uuid: 'turn-1-reply' },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'On Claude.' }] },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await current.host.flushStreamedEvents(SESSION)
  await current.settleAccepted(first, 'first')

  await switchAndDie(current, 'codex')
  expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
  expect(await dividers(current)).toMatchObject([{ fromAgent: 'claude', toAgent: 'codex' }])
  await current.settleAccepted(await sendRecoveredCard(current), 'on-codex')

  await switchAndDie(current, 'claude')
  expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
  await sendRecoveredCard(current)

  await current.crashRestartHostFromDisk()
  expect(await dividers(current)).toMatchObject([
    { fromAgent: 'claude', toAgent: 'codex' },
    { fromAgent: 'codex', toAgent: 'claude' }
  ])
})

it('tells each claimed pick once, including one whose agent the chat already switched to', async () => {
  const onMessageAdmitted = vi.fn()
  const current = await createRig({ onMessageAdmitted })
  const running = await current.workingSend()
  onMessageAdmitted.mockClear()
  for (const text of ['Codex one', 'Codex two']) {
    const sent = await current.send(text, 'queue-if-active', {
      targetSelection: { agent: 'codex' }
    }).result
    expect(sent).toMatchObject({ ok: true, value: { queued: {} } })
  }
  const before = current.dispatch.mock.calls.length
  // The first card waits on its account lookup, then switches; the second finds Codex there.
  await current.settleAccepted(running, 'running')
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
  await current.settleAccepted(current.dispatch.mock.calls[before]![0].clientMessageId, 'one')
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 2))
  expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
  expect(onMessageAdmitted.mock.calls.map(([message]) => message.body.blocks[0].text)).toEqual([
    'Codex one',
    'Codex two'
  ])
})

it('with switching off, a pick is dropped, told once at send, and never looks up an account', async () => {
  gate.released = false
  const onMessageAdmitted = vi.fn()
  const resolveSwitchAccountHome = vi.fn(async () => codexHome)
  const current = await createRig({ onMessageAdmitted, resolveSwitchAccountHome })
  const first = await current.workingSend()
  await current.settleAccepted(first, 'first')
  onMessageAdmitted.mockClear()
  const before = current.dispatch.mock.calls.length

  const sent = await current.send('Stay on Claude', undefined, {
    targetSelection: { agent: 'codex' }
  }).result
  expect(sent).toMatchObject({ ok: true, value: { submission: {} } })
  expect(onMessageAdmitted).toHaveBeenCalledTimes(1)
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
  expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
  expect(resolveSwitchAccountHome).not.toHaveBeenCalled()
  expect(onMessageAdmitted).toHaveBeenCalledTimes(1)
  expect(await dividers(current)).toEqual([])
})

it('writes a divider a failed write still owes before the next switch replaces it', async () => {
  const current = await createRig()
  const first = await current.workingSend()
  current
    .providerEvents()
    .appendItem(
      { provider: 'claude', sessionId: THREAD, uuid: 'turn-1-reply' },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'On Claude.' }] },
      { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  await current.host.flushStreamedEvents(SESSION)
  await current.settleAccepted(first, 'first')
  const journal = current.host.collaboratorsForTests().sessions.get(SESSION)!.journal
  const append = journal.appendItem.bind(journal)
  const failing = vi.spyOn(journal, 'appendItem').mockImplementationOnce(async () => {
    throw new Error('disk full')
  })
  const before = current.dispatch.mock.calls.length
  await current.send('On Codex', undefined, { targetSelection: { agent: 'codex' } }).result
  await eventually(() => expect(current.store.getRecord(SESSION)?.provider).toBe('codex'))
  failing.mockImplementation(append)
  expect(await dividers(current)).toEqual([])

  const back = await current.send('Back on Claude', undefined, {
    fence: current.store.getConversation(SESSION)!.currentFence,
    targetSelection: { agent: 'claude' }
  }).result
  expect(back).toMatchObject({ ok: true })
  await eventually(() => expect(current.store.getRecord(SESSION)?.provider).toBe('claude'))
  await eventually(() => expect(current.dispatch.mock.calls.length).toBeGreaterThan(before))
  expect(await dividers(current)).toMatchObject([
    { fromAgent: 'claude', toAgent: 'codex' },
    { fromAgent: 'codex', toAgent: 'claude' }
  ])
})

it('first handover of a picked message does zero notice-only journal reads with or without a listener', async () => {
  async function measureSameAgentSend(options: {
    picked: boolean
    withListener: boolean
  }): Promise<{ bodyReads: number; turnReads: number }> {
    const onMessageAdmitted = options.withListener ? vi.fn() : undefined
    const current = await createRig(onMessageAdmitted ? { onMessageAdmitted } : {})
    const first = await current.workingSend()
    await current.settleAccepted(first, 'first')
    onMessageAdmitted?.mockClear()

    const journal = current.host.collaboratorsForTests().sessions.get(SESSION)!.journal
    const itemBodySpy = vi.spyOn(journal.reads, 'itemBody')
    const readWorkSpy = vi.spyOn(journal, 'readWork')
    const before = current.dispatch.mock.calls.length

    const sent = await current.send(
      'Same-agent message',
      undefined,
      options.picked ? { targetSelection: { agent: 'claude' } } : undefined
    ).result
    expect(sent).toMatchObject({ ok: true, value: { submission: {} } })
    const clientMessageId = sent.ok && 'submission' in sent.value ? sent.value.clientMessageId : ''

    await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))

    if (onMessageAdmitted) {
      expect(onMessageAdmitted).toHaveBeenCalledTimes(1)
      expect(onMessageAdmitted.mock.calls[0]![0]).toMatchObject({
        sessionId: SESSION,
        clientMessageId,
        joinsRunningTurn: false
      })
    }

    const bodyReads = itemBodySpy.mock.calls.filter(
      ([key]) => key === agentJournalSubmissionKey(clientMessageId)
    ).length
    const turnReads = readWorkSpy.mock.calls.filter(([, op]) => op.kind === 'turn').length
    await current.dispose()
    rig = undefined
    return { bodyReads, turnReads }
  }

  const baseline = await measureSameAgentSend({ picked: false, withListener: true })
  const pickedWithListener = await measureSameAgentSend({ picked: true, withListener: true })
  const pickedWithoutListener = await measureSameAgentSend({ picked: true, withListener: false })

  expect(pickedWithListener).toEqual(baseline)
  expect(pickedWithoutListener).toEqual(baseline)
})

it('direct Send now and Retry after a failed handover do not fire an admission notice', async () => {
  const onMessageAdmitted = vi.fn()
  const current = await createRig({ onMessageAdmitted })

  // 1. Direct Send now of a queued picked card skips onMessageAdmitted (matching unpicked cards).
  await current.workingSend()
  const directQueued = await current.send('Direct send now', 'queue-if-active', {
    targetSelection: { agent: 'claude' }
  }).result
  if (!directQueued.ok || !('queued' in directQueued.value)) {
    throw new Error('expected queued card')
  }
  const directCardId = directQueued.value.queued.messageId
  expect(await current.stop()).toMatchObject({ ok: true })
  onMessageAdmitted.mockClear()
  const beforeDirect = current.dispatch.mock.calls.length
  expect(await current.sendNow(directCardId)).toMatchObject({ ok: true })
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(beforeDirect + 1))
  expect(onMessageAdmitted).not.toHaveBeenCalled()
  const directDispatchedId = current.dispatch.mock.calls[beforeDirect]![0].clientMessageId
  expect(await current.resume()).toMatchObject({ ok: true })

  // 2. Retry after a failed handover does not fire a second admission notice.
  const retryQueued = await current.send('Fail then retry', 'queue-if-active', {
    targetSelection: { agent: 'claude' }
  }).result
  if (!retryQueued.ok || !('queued' in retryQueued.value)) {
    throw new Error('expected queued card')
  }
  const retryCardId = retryQueued.value.queued.messageId
  onMessageAdmitted.mockClear()
  const beforeClaim = current.dispatch.mock.calls.length
  await current.settleAccepted(directDispatchedId, 'direct-send-now')
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(beforeClaim + 1))
  const claimedId = current.dispatch.mock.calls[beforeClaim]![0].clientMessageId
  expect(onMessageAdmitted).toHaveBeenCalledTimes(1)

  await current.settleRejected(claimedId, 'temporary failure')
  await eventually(async () => {
    const cards = await current.drafts()
    expect(cards.find((c) => c.messageId === retryCardId)).toMatchObject({ state: 'returned' })
  })

  onMessageAdmitted.mockClear()
  const beforeRetry = current.dispatch.mock.calls.length
  expect(await current.sendNow(retryCardId)).toMatchObject({ ok: true })
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(beforeRetry + 1))
  expect(onMessageAdmitted).not.toHaveBeenCalled()
})

it('a synchronous throw in onMessageAdmitted does not strand the handover finalizer or hang Close', async () => {
  const onMessageAdmitted = vi.fn(() => {
    throw new Error('listener boom')
  })
  const current = await createRig({ onMessageAdmitted })
  const first = await current.workingSend()
  await current.settleAccepted(first, 'first')
  onMessageAdmitted.mockClear()

  const journal = current.host.collaboratorsForTests().sessions.get(SESSION)!.journal
  const sent = await current.send('Throwing notice', undefined, {
    targetSelection: { agent: 'claude' }
  }).result
  expect(sent).toMatchObject({ ok: true, value: { submission: {} } })
  const clientMessageId = sent.ok && 'submission' in sent.value ? sent.value.clientMessageId : ''

  await eventually(async () => {
    expect(onMessageAdmitted).toHaveBeenCalledTimes(1)
    expect(await current.submission(clientMessageId)).toMatchObject({ dispatchState: 'rejected' })
  })

  expect(closeStructuredAgentSessionHandovers(journal)).toBeUndefined()
  await current.host.close(SESSION, 'user-close')
})
