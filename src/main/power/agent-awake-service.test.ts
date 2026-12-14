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
  start: (type: string) => number,
  isStarted: (id: number) => boolean = () => true,
  platform: NodeJS.Platform = 'win32'
) {
  const assertion = { start: vi.fn(() => false), stop: vi.fn(), dispose: vi.fn() }
  const windowsAssertion = { start: vi.fn(), stop: vi.fn(), dispose: vi.fn() }
  const stop = vi.fn()
  const published = vi.fn()
  const service = new AgentAwakeService({
    blocker: { start, stop, isStarted },
    linuxAssertion: assertion,
    logger: { debug: vi.fn(), warn: vi.fn() },
    macosAssertion: assertion,
    platform,
    powerMonitor: null,
    windowsAssertion
  })
  service.subscribe(published)
  return { service, published, stop, windowsAssertion }
}

describe('AgentAwakeService', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps the Windows system request effective while holding the display independently', () => {
    const start = vi.fn(() => 0)
    const { service, stop, windowsAssertion } = createService(start)
    service.setMode('on')
    service.setStatuses([])
    expect(start.mock.calls).toEqual([['prevent-app-suspension']])
    expect(windowsAssertion.start).toHaveBeenCalledOnce()
    expect(service.getStatus().active).toBe(true)

    windowsAssertion.stop.mockImplementationOnce(() => {
      throw new Error('native stop failed')
    })
    service.setMode('off')
    expect(windowsAssertion.stop).toHaveBeenCalledOnce()
    expect(stop.mock.calls).toEqual([[0]])
    expect(service.getStatus().active).toBe(false)
    service.dispose()
  })

  it('keeps the existing Electron display fallback on macOS and Linux', () => {
    for (const platform of ['darwin', 'linux'] as const) {
      const start = vi.fn(() => 1)
      const { service, windowsAssertion } = createService(start, undefined, platform)
      service.setMode('on')
      service.setStatuses([])
      expect(start.mock.calls).toEqual([['prevent-display-sleep']])
      expect(windowsAssertion.start).not.toHaveBeenCalled()
      service.dispose()
    }
  })

  it('preserves the confirmed system request when Windows denies the display helper', () => {
    const { service, stop, windowsAssertion } = createService(() => 7)
    windowsAssertion.start.mockImplementation(() => {
      throw new Error('helper blocked')
    })
    service.setMode('on')
    service.setStatuses([])
    expect(service.getStatus().active).toBe(true)
    expect(windowsAssertion.start).toHaveBeenCalledOnce()
    expect(stop).not.toHaveBeenCalled()
    service.dispose()
    expect(stop.mock.calls).toEqual([[7]])
  })

  it('releases both Windows holds on idle and on dispose even when Electron throws', () => {
    let id = 0
    const start = vi.fn(() => ++id)
    const { service, stop, windowsAssertion } = createService(start)
    const working = { paneKey: 'pane', receivedAt: Date.now() }
    service.setMode('auto')
    service.setWslHostStatuses('host', [working])
    service.setWslHostStatuses('host', [working])
    expect(start.mock.calls).toEqual([['prevent-app-suspension']])
    expect(windowsAssertion.start).toHaveBeenCalledOnce()
    service.setWslHostStatuses('host', [])
    expect(stop.mock.calls).toEqual([[1]])
    expect(windowsAssertion.stop).toHaveBeenCalledOnce()
    expect(service.getStatus().active).toBe(false)
    service.setWslHostStatuses('host', [working])
    expect(windowsAssertion.start).toHaveBeenCalledTimes(2)
    stop.mockImplementationOnce(() => {
      throw new Error('stop failed')
    })
    service.dispose()
    expect(stop.mock.calls).toEqual([[1], [2]])
    expect(windowsAssertion.stop).toHaveBeenCalledTimes(2)
    expect(service.getStatus().active).toBe(false)
  })

  it('only starts the Windows assertion after Electron confirms the system request', () => {
    let confirmed = false
    const start = vi
      .fn(() => 7)
      .mockImplementationOnce(() => {
        throw new Error('blocker unavailable')
      })
    const { service, published, windowsAssertion } = createService(start, () => confirmed)

    service.setMode('on')
    expect(service.getStatus()).toEqual({ mode: 'on', active: false })
    expect(published).toHaveBeenLastCalledWith({ mode: 'on', active: false })
    expect(windowsAssertion.start).not.toHaveBeenCalled()
    service.setStatuses([])
    expect(service.getStatus().active).toBe(false)
    expect(windowsAssertion.start).not.toHaveBeenCalled()

    confirmed = true
    service.setStatuses([])
    expect(windowsAssertion.start).toHaveBeenCalledOnce()
    expect(service.getStatus()).toEqual({ mode: 'on', active: true })
    expect(published).toHaveBeenLastCalledWith({ mode: 'on', active: true })
    service.dispose()
  })

  it('releases the display on a lost system request without restarting on heartbeats', () => {
    vi.useFakeTimers({ now: 1_000_000 })
    let systemActive = true
    const start = vi.fn(() => 7)
    const { service, windowsAssertion, published } = createService(start, () => systemActive)
    const working: AgentAwakeStatus = {
      paneKey: 'pane-1',
      state: 'working',
      receivedAt: 1_000_000,
      observedInCurrentRuntime: true
    }

    service.setMode('auto')
    service.updateStatus(working.paneKey, working)
    expect(service.getStatus().active).toBe(true)
    systemActive = false
    service.updateStatus(working.paneKey, working)
    expect(windowsAssertion.stop).toHaveBeenCalledOnce()
    expect(service.getStatus()).toEqual({ mode: 'auto', active: false })
    expect(published).toHaveBeenLastCalledWith({ mode: 'auto', active: false })

    for (let i = 0; i < 5; i++) {
      service.observeStatusFreshness(working)
    }
    expect(start.mock.calls).toEqual([['prevent-app-suspension']])
    expect(windowsAssertion.start).toHaveBeenCalledOnce()

    systemActive = true
    service.updateStatus(working.paneKey, working)
    expect(service.getStatus().active).toBe(true)
    systemActive = false
    service.observeStatusFreshness(working)
    expect(windowsAssertion.stop).toHaveBeenCalledTimes(2)
    expect(published).toHaveBeenLastCalledWith({ mode: 'auto', active: false })
    service.dispose()
  })

  it('fails closed when the Windows system request can no longer be verified', () => {
    let available = true
    const { service, stop, windowsAssertion } = createService(
      () => 7,
      () => {
        if (!available) {
          throw new Error('blocker unavailable')
        }
        return true
      }
    )
    service.setMode('on')
    available = false
    expect(service.getStatus().active).toBe(false)
    expect(windowsAssertion.stop).toHaveBeenCalledOnce()
    expect(stop.mock.calls).toEqual([[7]])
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
})
