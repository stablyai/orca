import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentAwakeService } from './agent-awake-service'
import type { AgentAwakeStatus } from './agent-awake-status-lease'

function createService(start: () => number, isStarted: () => boolean = () => true) {
  const assertion = { start: vi.fn(() => false), stop: vi.fn(), dispose: vi.fn() }
  const published = vi.fn()
  const service = new AgentAwakeService({
    blocker: { start, stop: vi.fn(), isStarted },
    linuxAssertion: assertion,
    logger: { debug: vi.fn(), warn: vi.fn() },
    macosAssertion: assertion,
    platform: 'win32',
    powerMonitor: null
  })
  service.subscribe(published)
  return { service, published }
}

describe('AgentAwakeService', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('reports inactive until the sleep blocker actually starts', () => {
    let fail = true
    const { service, published } = createService(() => {
      if (fail) {
        throw new Error('blocker unavailable')
      }
      return 7
    })

    service.setMode('on')
    expect(service.getStatus()).toEqual({ mode: 'on', active: false })
    expect(published).toHaveBeenLastCalledWith({ mode: 'on', active: false })

    fail = false
    service.setBlockedByTeam(true)
    service.setBlockedByTeam(false)
    expect(service.getStatus()).toEqual({ mode: 'on', active: true })
    expect(published).toHaveBeenLastCalledWith({ mode: 'on', active: true })
    service.dispose()
  })

  it('does not retry a failed blocker on every agent heartbeat in auto mode', () => {
    vi.useFakeTimers({ now: 1_000_000 })
    const start = vi.fn(() => 7)
    const { service } = createService(start, () => false)
    const working: AgentAwakeStatus = {
      paneKey: 'pane-1',
      state: 'working',
      receivedAt: 1_000_000,
      observedInCurrentRuntime: true
    }

    service.setMode('auto')
    service.updateStatus(working.paneKey, working)
    expect(start).toHaveBeenCalledTimes(1)
    expect(service.getStatus()).toEqual({ mode: 'auto', active: false })

    for (let i = 0; i < 5; i++) {
      service.observeStatusFreshness(working)
    }
    expect(start).toHaveBeenCalledTimes(1)
    expect(start).toHaveBeenCalledWith('prevent-app-suspension')
    service.dispose()
  })
})
