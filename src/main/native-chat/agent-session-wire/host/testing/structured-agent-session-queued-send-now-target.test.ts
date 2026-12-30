import { afterEach, expect, it, vi } from 'vitest'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION as SESSION } from './structured-agent-session-host-test-data.test-fixture'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

const gate = vi.hoisted(() => ({ released: true }))
vi.mock(
  '../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => gate.released })
)

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  gate.released = true
  await rig?.dispose()
  rig = undefined
})

const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const

async function queueCodexPick(
  resolveSwitchAccountHome: () => Promise<typeof codexHome>
): Promise<{ current: QueuedMessageTestRig; running: string; messageId: string }> {
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: { isProviderSwitchReleased: () => gate.released, resolveSwitchAccountHome }
  })
  rig = current
  const running = await current.workingSend()
  // The card also carries the outgoing Claude model, which must never reach Codex.
  const queued = await current.send('Run this on Codex', 'queue-if-active', {
    carried: { model: 'claude-opus-4-8' },
    targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
  }).result
  if (!queued.ok || !('queued' in queued.value)) {
    throw new Error('expected the pick to queue')
  }
  return { current, running, messageId: queued.value.queued.messageId }
}

function card(current: QueuedMessageTestRig, messageId: string) {
  return current.host
    .collaboratorsForTests()
    .sessions.get(SESSION)!
    .journal.queuedMessages.get(messageId)
}

it('never steers a pick into the running turn; it switches once the turn ends', async () => {
  const { current, running, messageId } = await queueCodexPick(async () => codexHome)
  const before = current.dispatch.mock.calls.length

  expect(await current.sendNow(messageId)).toMatchObject({
    ok: true,
    value: { queued: { messageId } }
  })
  expect(await card(current, messageId)).toMatchObject({ deliveryMode: 'queue', state: 'waiting' })
  expect(current.dispatch.mock.calls).toHaveLength(before)

  await current.settleAccepted(running, 'running')
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
  expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
})

async function refusedCard(): Promise<{ current: QueuedMessageTestRig; id: string }> {
  const current = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    probeOwner: async () => ({ outcome: 'pid-absent' })
  })
  rig = current
  await current.host.tabs.setSessionTabVisibility(SESSION, true)
  const running = await current.workingSend()
  const { id, result } = current.send('Which color?', 'queue-if-active', {
    carried: { model: 'claude-opus-5-5' }
  })
  expect(await result).toMatchObject({ ok: true, value: { queued: { messageId: id } } })
  const cliTooOld = { model: 'Opus 5.5', agent: 'claude' as const, minVersion: '2.1.280' }
  current.dispatch.mockResolvedValueOnce({
    state: 'rejected',
    ...agentSessionFailureWords(agentSessionFailureFact('modelUnavailable', { cliTooOld }), {
      surface: 'rejection'
    })
  })
  await current.settleAccepted(running, 'running')
  await eventually(async () => expect(await card(current, id)).toMatchObject({ state: 'returned' }))
  return { current, id }
}

it('sends a card its model refused once after the update, however many devices pressed it', async () => {
  const { current, id } = await refusedCard()
  const update = Promise.withResolvers<{ ok: true; version: string }>()
  const press = () => current.host.restartResume.continueAfterClaudeUpdate(SESSION, update.promise)
  const pressed = Promise.all([press(), press()])
  update.resolve({ ok: true, version: '2.1.280' })
  await pressed

  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(3))
  expect(current.dispatch.mock.calls[2]![0]).toMatchObject({
    body: { blocks: [{ text: 'Which color?' }] },
    executionOptions: { model: 'claude-opus-5-5' }
  })
  expect(await card(current, id)).toMatchObject({ state: 'dispatched' })
  expect(await current.sendNow(id)).toMatchObject({ ok: true })
  expect(current.dispatch.mock.calls).toHaveLength(3)
})

it('keeps that message when Orca quits before the new Claude takes it', async () => {
  const { current, id } = await refusedCard()
  current.holdNextStart()
  await current.host.restartResume.continueAfterClaudeUpdate(
    SESSION,
    Promise.resolve({ ok: true, version: '2.1.280' })
  )
  expect(await card(current, id)).toMatchObject({ state: 'dispatched' })
  await current.crashRestartHostFromDisk()

  await eventually(async () => {
    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    expect(page.ok && page.page.queuedMessages).toMatchObject([
      { state: 'waiting', body: { blocks: [{ text: 'Which color?' }] } }
    ])
  })
  expect(current.dispatch.mock.calls).toHaveLength(2)
})
