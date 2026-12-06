import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION } from '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION as SESSION } from './structured-agent-session-host-test-data.test-fixture'
import { AgentSessionAcquisitionRefusal } from '../../providers/structured-agent-session-adapter-errors'
import { StructuredAgentSessionQueuedMessageDrain } from '../../delivery/structured-agent-session-queued-messages'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

vi.mock(
  '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => true })
)

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await rig?.dispose()
  rig = undefined
})

const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const
const claudeHome = { variable: 'CLAUDE_CONFIG_DIR', path: '/private-fixture/claude' } as const

async function dividers(current: QueuedMessageTestRig) {
  const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
  return page.ok
    ? page.page.items.filter(
        (item) =>
          item.body.kind === 'status' &&
          item.body.presentation === AGENT_SESSION_HARNESS_SWITCHED_PRESENTATION
      )
    : []
}

it('keeps the switch when its first launch fails, shows why, and recovers by Retry or a pick back', async () => {
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: {
      isProviderSwitchReleased: () => true,
      resolveSwitchAccountHome: async (agent) => (agent === 'codex' ? codexHome : claudeHome)
    }
  })
  const current = rig
  const first = await current.workingSend()
  await current.settleAccepted(first, 'first')
  const before = current.dispatch.mock.calls.length

  current.failNextStart(new AgentSessionAcquisitionRefusal('Not logged in', 'notSignedIn'))
  const sent = current.send('Start on Codex', undefined, { targetSelection: { agent: 'codex' } })
  expect(await sent.result).toMatchObject({ ok: true })
  const returned = async () => {
    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    return page.ok ? page.page.queuedMessages?.find((card) => card.state === 'returned') : undefined
  }
  // The chat stays on Codex with its divider; the card says why, in words the user can act on.
  await eventually(async () =>
    expect(await returned()).toMatchObject({
      returnedReason: "Codex isn't signed in. Run `codex login`."
    })
  )
  expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
  expect(await dividers(current)).toHaveLength(1)
  expect(current.dispatch.mock.calls).toHaveLength(before)

  // Signed in now: Retry relaunches Codex for that message.
  const card = await returned()
  expect(await current.sendNow(card!.messageId)).toMatchObject({ ok: true })
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
  expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
  await current.settleAccepted(current.dispatch.mock.calls[before]![0].clientMessageId, 'codex')

  // A pick back sends on the old agent.
  const back = current.send('Back on Claude', undefined, { targetSelection: { agent: 'claude' } })
  expect(await back.result).toMatchObject({ ok: true })
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 2))
  expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
})

it('never makes Stop wait on a pick resolving its account, and a late account stages nothing', async () => {
  let release: (home: typeof codexHome) => void = () => {}
  const resolving = new Promise<typeof codexHome>((resolve) => (release = resolve))
  const resolveSwitchAccountHome = vi.fn(() => resolving)
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: { isProviderSwitchReleased: () => true, resolveSwitchAccountHome }
  })
  const current = rig
  const running = await current.workingSend()
  const picked = current.send('On Codex', 'queue-if-active', {
    targetSelection: { agent: 'codex' }
  })
  expect(await picked.result).toMatchObject({ ok: true })
  await current.settleAccepted(running, 'running')
  await eventually(() => expect(resolveSwitchAccountHome).toHaveBeenCalled())

  // Stop answers while the account is still being read, and later sends no longer wait on it.
  expect(await current.stop()).toMatchObject({ ok: true })
  const before = current.dispatch.mock.calls.length
  // A failed read of the stale pick parks delivery; it never fails the next send instead.
  const session = current.host.collaboratorsForTests().sessions.get(SESSION)!
  const stale = session.pickResolving
  const read = session.journal.reads.submission.bind(session.journal.reads)
  let failures = 0
  vi.spyOn(session.journal.reads, 'submission').mockImplementation(async (id) => {
    if (id === stale && failures < 2) {
      failures++
      throw new Error('busy')
    }
    return read(id)
  })
  const next = current.send('Still on Claude', undefined, { targetSelection: { agent: 'claude' } })
  expect(await next.result).toMatchObject({ ok: true })
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
  expect(failures).toBe(2)
  // The drain reschedules once the stale pick's settlement has finished, landed or not.
  const scheduled = vi.spyOn(StructuredAgentSessionQueuedMessageDrain.prototype, 'schedule')
  release(codexHome)
  await eventually(() => expect(scheduled).toHaveBeenCalled())
  await eventually(() =>
    expect(
      current.host.collaboratorsForTests().sessions.get(SESSION)?.pickResolving
    ).toBeUndefined()
  )
  expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
  expect(current.store.getRecord(SESSION)?.pendingProviderSwitch).toBeUndefined()
})

it('holds a pick whose account fails and never reports its send as admitted', async () => {
  const onMessageAdmitted = vi.fn()
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: {
      isProviderSwitchReleased: () => true,
      onMessageAdmitted,
      resolveSwitchAccountHome: async () => {
        throw new Error('no key')
      }
    }
  })
  const current = rig
  const running = await current.workingSend()
  const picked = current.send('On Codex', 'queue-if-active', {
    targetSelection: { agent: 'codex' }
  })
  expect(await picked.result).toMatchObject({ ok: true })
  onMessageAdmitted.mockClear()
  await current.settleAccepted(running, 'running')
  await eventually(async () => {
    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    expect(page.ok && page.page.queuedMessages?.[0]).toMatchObject({ paused: true })
  })
  expect(onMessageAdmitted).not.toHaveBeenCalled()
  expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
})

it('retries taking back a failed pick after a transient write failure, so the chat never stays parked', async () => {
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: {
      isProviderSwitchReleased: () => true,
      resolveSwitchAccountHome: async () => {
        throw new Error('no key')
      }
    }
  })
  const current = rig
  const running = await current.workingSend()
  const session = current.host.collaboratorsForTests().sessions.get(SESSION)!
  const write = session.journal.write.bind(session.journal)
  let failures = 0
  vi.spyOn(session.journal, 'write').mockImplementation((command, ...rest) => {
    // Only the take-back of the failed pick, never a restart or close hold.
    if (
      command.kind === 'hold-unsent' &&
      command.hold.cause === 'chatClosed' &&
      command.hold.select !== undefined &&
      'only' in command.hold.select &&
      failures === 0
    ) {
      failures++
      return Promise.reject(new Error('busy'))
    }
    return write(command, ...rest)
  })
  const picked = current.send('On Codex', 'queue-if-active', {
    targetSelection: { agent: 'codex' }
  })
  expect(await picked.result).toMatchObject({ ok: true })
  await current.settleAccepted(running, 'running')
  await eventually(async () => {
    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    expect(page.ok && page.page.queuedMessages?.[0]).toMatchObject({ paused: true })
  })
  expect(failures).toBe(1)
  expect(session.pickResolving).toBeUndefined()
})
