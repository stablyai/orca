import { afterEach, expect, it, vi } from 'vitest'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION as SESSION } from './structured-agent-session-host-test-data.test-fixture'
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

const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const

it('leaves a pick unclaimed while its chat owes work, then switches once the work is done', async () => {
  let dispatchOpen = true
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: {
      isProviderSwitchReleased: () => true,
      resolveSwitchAccountHome: async () => codexHome,
      hasOpenDispatch: () => dispatchOpen
    }
  })
  const current = rig
  const first = await current.workingSend()
  await current.settleAccepted(first, 'first')
  const before = current.dispatch.mock.calls.length

  const picked = await current.send('On Codex', undefined, { targetSelection: { agent: 'codex' } })
    .result
  expect(picked).toMatchObject({ ok: true, value: { queued: {} } })
  // ast-grep-ignore: test-no-real-time-wait -- proving no claim happens needs a window for one to.
  await new Promise((resolve) => setTimeout(resolve, 300))
  // No switch happens while open work is still owed.
  expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
  expect(current.dispatch.mock.calls).toHaveLength(before)

  dispatchOpen = false
  current.host.collaboratorsForTests().clientDelivery.publishGenerationEnded(SESSION)
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
  expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
})

it('keeps a claimed pick on the card a restart returns its send to', async () => {
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    probeOwner: async () => ({ outcome: 'pid-absent' }),
    hostDeps: {
      isProviderSwitchReleased: () => true,
      resolveSwitchAccountHome: async () => codexHome
    }
  })
  const current = rig
  // Claimed, its switch not yet committed, when the host dies.
  const update = current.store.updateRecord.bind(current.store)
  const committing = vi
    .spyOn(current.store, 'updateRecord')
    .mockImplementation((id, command) =>
      command.kind === 'commit-provider-switch' ? new Promise(() => {}) : update(id, command)
    )
  const running = await current.workingSend()
  const picked = current.send('On Codex', 'queue-if-active', {
    targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
  })
  expect(await picked.result).toMatchObject({ ok: true })
  await current.settleAccepted(running, 'running')
  await eventually(() =>
    expect(
      committing.mock.calls.some(([, command]) => command.kind === 'commit-provider-switch')
    ).toBe(true)
  )
  committing.mockRestore()
  await current.crashRestartHostFromDisk()

  await eventually(async () => {
    // The history read opens the restarted chat; its card is the original one, back to waiting.
    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    const id = page.ok ? page.page.queuedMessages?.[0]?.messageId : undefined
    const journal = current.host.collaboratorsForTests().sessions.get(SESSION)?.journal
    expect(id && (await journal?.queuedMessages.get(id))).toMatchObject({
      state: 'waiting',
      targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
    })
  })
})

it("lets another agent's message past a waiting pick and a person's later card", async () => {
  let dispatchOpen = true
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: {
      isProviderSwitchReleased: () => true,
      resolveSwitchAccountHome: async () => codexHome,
      hasOpenDispatch: () => dispatchOpen
    }
  })
  const current = rig
  const first = await current.workingSend()
  await current.settleAccepted(first, 'first')
  const before = current.dispatch.mock.calls.length

  for (const [text, options] of [
    ['On Codex', { targetSelection: { agent: 'codex' } }],
    ['A person, later', {}],
    [
      'Result from a worker',
      {
        internal: true as const,
        from: { kind: 'agent' as const, senders: [], orchestration: null }
      }
    ]
  ] as const) {
    expect(await current.send(text, 'queue-if-active', options).result).toMatchObject({ ok: true })
  }
  // The worker's message reaches Claude; the pick and the person's later card wait.
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
  expect(JSON.stringify(current.dispatch.mock.calls[before]![0])).toContain('Result from a worker')
  expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
  await current.settleAccepted(current.dispatch.mock.calls[before]![0].clientMessageId, 'mail')

  dispatchOpen = false
  current.host.collaboratorsForTests().clientDelivery.publishGenerationEnded(SESSION)
  await eventually(() => expect(current.store.getRecord(SESSION)?.provider).toBe('codex'))
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 2))
  expect(JSON.stringify(current.dispatch.mock.calls[before + 1]![0])).toContain('On Codex')
})
