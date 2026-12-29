import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const rpc = vi.hoisted(() => ({ hostUp: false, sent: 0 }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async () => {
    rpc.sent += 1
    if (!rpc.hostUp) {
      throw Object.assign(new Error('This host stopped while idle.'), {
        code: 'runtime_idle_stopped'
      })
    }
    return { ok: true, result: {} }
  }
}))

import { useAppStore } from '@/store/index'
import { callLayoutApply } from '@/runtime/workspace-layout/commands/layout-apply-call'
import { runtimeStatusEntry } from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import { paneHostWait } from './pane-vm-wake-wait'

const HOST = 'wsl:Ubuntu'
const publishHost = (runtimeId: string): void =>
  useAppStore.setState({
    runtimeStatusByEnvironmentId: new Map([[HOST, runtimeStatusEntry(runtimeId, true)]])
  })

function startPane() {
  const session = { waitTeardowns: new Array<() => void>(), disposed: false }
  const answers: boolean[] = []
  const shown: boolean[] = []
  callLayoutApply(
    { kind: 'environment', environmentId: HOST },
    'repo::/a',
    { type: 'startPane', tabId: 't', paneKey: 't:l' },
    (reply) => answers.push(reply !== null),
    undefined,
    undefined,
    undefined,
    paneHostWait(session, (waiting) => shown.push(waiting))
  )
  return { session, answers, shown }
}

beforeEach(() => {
  vi.useFakeTimers()
  rpc.hostUp = false
  rpc.sent = 0
  publishHost('before-the-stop')
})
afterEach(() => vi.useRealTimers())

it('sends a start an idle-stopped host refused exactly once more, however late the host is back', async () => {
  const { answers, shown } = startPane()
  await vi.advanceTimersByTimeAsync(30 * 60_000)
  expect(rpc.sent).toBe(1)
  expect(shown).toEqual([true])

  rpc.hostUp = true
  publishHost('after-the-start')
  publishHost('after-the-start')
  await vi.advanceTimersByTimeAsync(1_000)
  expect(rpc.sent).toBe(2)
  expect(answers).toEqual([true])
  expect(shown).toEqual([true, false])
})

it('never starts a pane that closed while it waited', async () => {
  const { session, answers } = startPane()
  await vi.advanceTimersByTimeAsync(10)
  session.disposed = true
  session.waitTeardowns.slice().forEach((stop) => stop())
  rpc.hostUp = true
  publishHost('after-the-start')
  await vi.advanceTimersByTimeAsync(1_000)
  expect(rpc.sent).toBe(1)
  expect(answers).toEqual([false])
})
