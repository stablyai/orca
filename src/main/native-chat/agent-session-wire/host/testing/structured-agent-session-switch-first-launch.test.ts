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
  vi.restoreAllMocks()
  await rig?.dispose()
  rig = undefined
})

const codexHome = { variable: 'CODEX_HOME', path: '/private-fixture/codex' } as const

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
  const next = current.send('Still on Claude', undefined, { targetSelection: { agent: 'claude' } })
  expect(await next.result).toMatchObject({ ok: true })
  await eventually(() => expect(current.dispatch.mock.calls).toHaveLength(before + 1))
  release(codexHome)
  await Promise.resolve()
  expect(current.store.getRecord(SESSION)?.provider).toBe('claude')
})
