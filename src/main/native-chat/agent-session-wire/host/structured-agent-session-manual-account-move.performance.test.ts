import { expect, it, vi } from 'vitest'
import { rig, setup } from './structured-agent-session-manual-account-move.test-fixture'

// #76744 left a deadline pending for every finished move.
it.each([100, 1000])(
  'clears deadlines for %i sleeping assignments and refusal',
  async (count) => {
    const snapshot = await setup()
    expect((await rig.host.moveAccount(await snapshot())).outcome).toBe('assigned')
    const input = await snapshot()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const scheduled = vi.spyOn(globalThis, 'setTimeout')
    const cleared = vi.spyOn(globalThis, 'clearTimeout')
    const outstanding = () => {
      const removed = new Set(cleared.mock.calls.map(([handle]) => handle))
      return scheduled.mock.calls.filter(
        ([, ms], i) => ms === 123456 && !removed.has(scheduled.mock.results[i].value)
      ).length
    }
    const deadlines = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController()
      setTimeout(() => controller.abort(), ms)
      return controller.signal
    })
    try {
      input.deadline = Date.now() + 123456
      for (let i = 0; i < count; i++) {
        expect((await rig.host.moveAccount(input)).outcome).toBe('assigned')
      }
      expect(outstanding()).toBe(0)
      input.hasActiveWorkerDispatch = () => true
      expect((await rig.host.moveAccount(input)).outcome).toBe('refused')
      expect(outstanding()).toBe(0)
    } finally {
      scheduled.mockRestore()
      cleared.mockRestore()
      deadlines.mockRestore()
      vi.useRealTimers()
    }
  },
  30000
)
