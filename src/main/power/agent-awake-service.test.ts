import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentAwakeService } from './agent-awake-service'
import {
  AGENT_MAINTENANCE_ACTIVE_AFTER_MS,
  type AgentAwakeStatus
} from './agent-awake-status-lease'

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

  it('excludes monitoring/remote panes and ages silent panes into pseudo-inactive for maintenance without dropping keep-awake', () => {
    vi.useFakeTimers({ now: 1_000_000 })
    const { service } = createService(() => 7)
    service.setMode('auto')

    service.updateStatus('monitor-pane', {
      paneKey: 'monitor-pane',
      state: 'working',
      receivedAt: 1_000_000,
      observedInCurrentRuntime: true,
      monitoring: true,
      worktreeId: 'repo-a::/repos/a'
    })
    service.updateStatus('ssh-pane', {
      paneKey: 'ssh-pane',
      state: 'working',
      receivedAt: 1_000_000,
      observedInCurrentRuntime: true,
      isRemoteHost: true,
      worktreeId: 'repo-ssh::/srv/repo'
    })
    // Both still keep the machine awake, but neither blocks local repo maintenance.
    expect(service.getStatus()).toEqual({ mode: 'auto', active: true })
    expect(service.getMaintenanceActiveWorktreeIds()).toEqual([])

    service.updateStatus('active-pane', {
      paneKey: 'active-pane',
      state: 'working',
      receivedAt: 1_000_000,
      observedInCurrentRuntime: true,
      worktreeId: 'repo-a::/repos/a'
    })
    expect(service.getMaintenanceActiveWorktreeIds()).toEqual(['repo-a::/repos/a'])

    // Still active at 59m; after 60m with no fresh hook activity, the pane becomes pseudo-inactive for maintenance while keep-awake stays active.
    vi.advanceTimersByTime(AGENT_MAINTENANCE_ACTIVE_AFTER_MS - 60_000)
    expect(service.getMaintenanceActiveWorktreeIds()).toEqual(['repo-a::/repos/a'])
    vi.advanceTimersByTime(60_001)
    expect(service.getMaintenanceActiveWorktreeIds()).toEqual([])
    expect(service.getStatus()).toEqual({ mode: 'auto', active: true })
    service.dispose()
  })
})
