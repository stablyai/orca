import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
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
  expect(await dividers(current)).toEqual([{ fromAgent: 'claude', toAgent: 'codex' }])
  await current.settleAccepted(await sendRecoveredCard(current), 'on-codex')

  await switchAndDie(current, 'claude')
  expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
  await sendRecoveredCard(current)

  await current.crashRestartHostFromDisk()
  expect(await dividers(current)).toEqual([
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
  expect(await dividers(current)).toEqual([
    { fromAgent: 'claude', toAgent: 'codex' },
    { fromAgent: 'codex', toAgent: 'claude' }
  ])
})
