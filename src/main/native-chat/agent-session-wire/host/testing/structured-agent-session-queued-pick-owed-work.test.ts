import { afterEach, expect, it, vi } from 'vitest'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

const owes = vi.hoisted(() => {
  const state: { answer: ((owes: boolean) => void) | null; asked: number } = {
    answer: null,
    asked: 0
  }
  return state
})
vi.mock('../../operations/structured-agent-session-provider-switch-commit', async (original) => ({
  ...(await original<object>()),
  sessionOwesWorkForProviderSwitch: () =>
    new Promise<boolean>((resolve) => {
      owes.asked += 1
      owes.answer = resolve
    })
}))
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

// #56507: owed work is asked mid-claim, so a close meanwhile cancels the claim, as after the capture.
it('claims nothing when the chat closes while its owed work is being read', async () => {
  const resolveSwitchAccountHome = vi.fn(async () => ({
    variable: 'CODEX_HOME' as const,
    path: '/private-fixture/codex'
  }))
  rig = await createQueuedMessageTestRig({
    agent: 'claude',
    restartable: true,
    hostDeps: { isProviderSwitchReleased: () => true, resolveSwitchAccountHome }
  })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const running = await rig.workingSend()
  const picked = rig.send('On Codex', 'queue-if-active', { targetSelection: { agent: 'codex' } })
  expect(await picked.result).toMatchObject({ ok: true, value: { queued: {} } })
  resolveSwitchAccountHome.mockClear()
  await rig.settleAccepted(running, 'running')
  await eventually(() => expect(owes.asked).toBeGreaterThan(0))
  const closing = rig.dispose()
  rig = undefined
  owes.answer?.(false)
  await closing
  await eventually(() =>
    expect(JSON.stringify(warn.mock.calls)).toContain('draining queued messages failed')
  )
  expect(resolveSwitchAccountHome).not.toHaveBeenCalled()
})
