import { afterEach, expect, it, vi } from 'vitest'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION as SESSION } from './structured-agent-session-host-test-data.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

vi.mock(
  '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release',
  () => ({ isAgentSessionProviderSwitchReleased: () => true })
)

let rig: QueuedMessageTestRig | undefined
afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const

it('keeps a claimed pick on the card a restart returns its send to', async () => {
  const resolveSwitchAccountHome = vi.fn(() => new Promise<typeof codexHome>(() => {}))
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    probeOwner: async () => ({ outcome: 'pid-absent' }),
    hostDeps: { isProviderSwitchReleased: () => true, resolveSwitchAccountHome }
  })
  const current = rig
  const running = await current.workingSend()
  const picked = current.send('On Codex', 'queue-if-active', {
    targetSelection: { agent: 'codex', options: { model: 'gpt-6.2-sol' } }
  })
  expect(await picked.result).toMatchObject({ ok: true })
  await current.settleAccepted(running, 'running')
  // Claimed, its account still resolving, when the host dies.
  await eventually(() => expect(resolveSwitchAccountHome).toHaveBeenCalled())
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

it('names no next card while an open worker task holds a switch, then sends the queue in order', async () => {
  let taskOpen = true
  const hasOpenDispatch = vi.fn(() => taskOpen)
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: {
      hasOpenDispatch,
      isProviderSwitchReleased: () => true,
      resolveSwitchAccountHome: async () => codexHome
    }
  })
  const current = rig
  const queue = async (text: string, agent?: 'codex') => {
    const { result } = current.send(
      text,
      'queue-if-active',
      agent ? { targetSelection: { agent } } : {}
    )
    expect(await result).toMatchObject({ ok: true, value: { queued: {} } })
  }
  const published = async () => {
    const page = await current.host.history({ sessionId: SESSION, direction: 'tail' })
    return page.ok
      ? [page.page.nextQueuedMessageId, page.page.queuedMessages?.map((card) => card.messageId)]
      : null
  }
  const running = await current.workingSend()
  await current.settleAccepted(running, 'running')
  await queue('first', 'codex')
  await queue('second')
  await current.host.queued.refresh.andDeliver(SESSION)
  expect(await published()).toEqual([null, [expect.any(String), expect.any(String)]])
  expect(current.dispatch).toHaveBeenCalledTimes(1)

  taskOpen = false
  current.host.queued.onWorkerTaskChanged(SESSION)
  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(2))
  await current.settleAccepted(current.dispatch.mock.calls[1]![0].clientMessageId, 'first')
  await eventually(() => expect(current.dispatch).toHaveBeenCalledTimes(3))
  const sent = current.dispatch.mock.calls.slice(1).map(([call]) => JSON.stringify(call))
  expect(sent[0]).toContain('first')
  expect(sent[1]).toContain('second')
  expect(current.store.getRecord(SESSION)?.provider).toBe('codex')
})
