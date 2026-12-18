import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import { bindAgentAwakeToHookStatus } from './agent-awake-hook-status-binding'
import { AgentAwakeService } from './agent-awake-service'
import {
  AGENT_AWAKE_STATUS_STALE_AFTER_MS,
  AGENT_MAINTENANCE_ACTIVE_AFTER_MS,
  type AgentAwakeStatus
} from './agent-awake-status-lease'

function createService(
  start: (type: 'prevent-app-suspension' | 'prevent-display-sleep') => number,
  isStarted: () => boolean = () => true,
  platform: NodeJS.Platform = 'win32'
) {
  const assertion = { start: vi.fn(() => false), stop: vi.fn(), dispose: vi.fn() }
  const stop = vi.fn()
  const published = vi.fn()
  const service = new AgentAwakeService({
    blocker: { start, stop, isStarted },
    linuxAssertion: assertion,
    logger: { debug: vi.fn(), warn: vi.fn() },
    macosAssertion: assertion,
    windowsAssertion: assertion,
    platform,
    powerMonitor: null
  })
  service.subscribe(published)
  return { service, published, stop }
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
    service.dispose()
  })

  it('holds owned chat rows past 2h until idle, owned-to-held expiry, or dispose while expiring terminal rows at 2h', () => {
    vi.useFakeTimers({ now: 1_000_000 })
    let activeBlockerId: number | null = null
    const { service, stop } = createService(
      () => {
        activeBlockerId = 7
        return 7
      },
      () => activeBlockerId !== null
    )
    stop.mockImplementation(() => {
      activeBlockerId = null
    })

    const rows = new Map<string, AgentStatusIpcPayload>()
    type MutationListener = Parameters<
      Parameters<typeof bindAgentAwakeToHookStatus>[0]['subscribeStatusRowMutations']
    >[0]
    let onMutation: MutationListener | null = null
    const unbind = bindAgentAwakeToHookStatus(
      {
        getStatusSnapshotForPane: (paneKey) => {
          const row = rows.get(paneKey)
          return row ? [row] : []
        },
        subscribeStatusRowMutations: (listener) => {
          onMutation = listener
          return () => {
            onMutation = null
          }
        },
        subscribeStatusFreshness: () => () => {}
      },
      service
    )

    const emitRow = (
      paneKey: string,
      state: AgentStatusIpcPayload['state'],
      structuredHost?: AgentStatusIpcPayload['structuredHost']
    ) => {
      const prev = rows.get(paneKey)
      const now = Date.now()
      const next: AgentStatusIpcPayload = {
        paneKey,
        state,
        prompt: '',
        connectionId: null,
        receivedAt: now,
        stateStartedAt: now,
        ...(structuredHost ? { structuredHost } : {})
      }
      rows.set(paneKey, next)
      onMutation?.({
        before: prev ? { paneKey: prev.paneKey } : null,
        after: { paneKey: next.paneKey }
      })
    }

    service.setMode('auto')

    emitRow('chat:1', 'working', 'owned')
    expect(service.getStatus()).toEqual({ mode: 'auto', active: true })
    expect(service.getWorkingAgentCount()).toBe(1)

    vi.advanceTimersByTime(AGENT_AWAKE_STATUS_STALE_AFTER_MS * 6)
    expect(service.getStatus()).toEqual({ mode: 'auto', active: true })
    expect(service.getWorkingAgentCount()).toBe(1)

    emitRow('chat:1', 'done', 'owned')
    expect(service.getStatus()).toEqual({ mode: 'auto', active: false })
    expect(service.getWorkingAgentCount()).toBe(0)

    emitRow('chat:1', 'working', 'owned')
    vi.advanceTimersByTime(AGENT_AWAKE_STATUS_STALE_AFTER_MS + 60_000)
    expect(service.getStatus()).toEqual({ mode: 'auto', active: true })

    emitRow('chat:1', 'working', 'held')
    expect(service.getStatus()).toEqual({ mode: 'auto', active: true })
    vi.advanceTimersByTime(AGENT_AWAKE_STATUS_STALE_AFTER_MS)
    expect(service.getStatus()).toEqual({ mode: 'auto', active: true })
    vi.advanceTimersByTime(1)
    expect(service.getStatus()).toEqual({ mode: 'auto', active: false })
    expect(service.getWorkingAgentCount()).toBe(0)

    emitRow('term-1', 'working')
    expect(service.getStatus()).toEqual({ mode: 'auto', active: true })
    vi.advanceTimersByTime(AGENT_AWAKE_STATUS_STALE_AFTER_MS + 1)
    expect(service.getStatus()).toEqual({ mode: 'auto', active: false })
    expect(service.getWorkingAgentCount()).toBe(0)

    emitRow('chat:1', 'working', 'owned')
    expect(service.getStatus()).toEqual({ mode: 'auto', active: true })
    const stopsBeforeDispose = stop.mock.calls.length
    service.dispose()
    expect(stop.mock.calls.length).toBe(stopsBeforeDispose + 1)
    unbind()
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

  it('uses prevent-app-suspension fallback on Windows and macOS when keepScreenOn is off, switching macOS to prevent-display-sleep when on', () => {
    for (const [platform, keepScreenOn, expected] of [
      ['win32', false, 'prevent-app-suspension'],
      ['darwin', false, 'prevent-app-suspension'],
      ['darwin', true, 'prevent-display-sleep'],
      ['linux', false, 'prevent-display-sleep']
    ] as const) {
      const start = vi.fn(() => 7)
      const { service } = createService(start, () => true, platform)
      service.applySettings({ mode: 'on', keepScreenOn })
      expect(start).toHaveBeenCalledWith(expected)
      service.dispose()
    }
  })
})
