import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WakaTimeActivityEvent } from '../../shared/wakatime/wakatime-types'
import { resolveSelectedRelayProjects } from './wakatime-relay-project-resolver'
import { WakaTimeRelayScheduler } from './wakatime-relay-scheduler'
import type { WakaTimeServiceStore } from './wakatime-service'

function createSeededRandom(seed = 42): () => number {
  let state = seed >>> 0
  return () => {
    state = (1664525 * state + 1013904223) >>> 0
    return state / 0x100000000
  }
}

describe('WakaTimeRelayScheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('emits immediately for every open project and repeats on the configured interval', () => {
    const events: WakaTimeActivityEvent[] = []
    // Fixed random=0.5 gives jitterRatio=1.0 when min===max (exact 2 min)
    const scheduler = new WakaTimeRelayScheduler(
      (event) => events.push(event),
      () => 0.5
    )

    scheduler.setOpenProjects([
      { project: 'orca', projectFolder: '/repos/orca', branch: 'pster-main', isRemote: false },
      { project: 'api', projectFolder: '/repos/api', branch: 'main', isRemote: true }
    ])
    scheduler.configure({ active: true, intervalMinutes: 2, intervalMaxMinutes: 2 })

    expect(scheduler.isActive).toBe(true)
    expect(scheduler.openProjectCount).toBe(2)
    expect(events).toHaveLength(2)
    expect(events[0]).toMatchObject({
      entity: 'Orca (orca)',
      entityType: 'app',
      source: 'relay',
      category: 'coding',
      project: 'orca',
      projectFolder: '/repos/orca',
      branch: 'pster-main',
      isWrite: true,
      isRemote: false
    })
    expect(events[1]).toMatchObject({
      entity: 'Orca (api)',
      entityType: 'app',
      project: 'api',
      projectFolder: '/repos/api',
      isRemote: true
    })

    vi.advanceTimersByTime(2 * 60_000)
    expect(events).toHaveLength(4)

    scheduler.configure({ active: false, intervalMinutes: 2, intervalMaxMinutes: 2 })
    vi.advanceTimersByTime(10 * 60_000)
    expect(events).toHaveLength(4)
    scheduler.dispose()
  })

  it('emits an Orca app heartbeat when no projects have open tabs', () => {
    const events: WakaTimeActivityEvent[] = []
    const scheduler = new WakaTimeRelayScheduler(
      (event) => events.push(event),
      () => 0.5
    )

    scheduler.configure({ active: true, intervalMinutes: 1, intervalMaxMinutes: 1 })
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      entity: 'Orca',
      entityType: 'app',
      source: 'relay',
      category: 'coding',
      isWrite: true
    })
    scheduler.dispose()
  })

  it('rotates naturally across selected projects with dynamic intervals instead of firing all at once', () => {
    const events: WakaTimeActivityEvent[] = []
    const scheduler = new WakaTimeRelayScheduler(
      (event) => events.push(event),
      createSeededRandom(1337)
    )

    scheduler.setOpenProjects([
      { project: 'orca', projectFolder: '/repos/orca', branch: 'pster-main', isRemote: false }
    ])
    const selected = [
      { project: 'bidchex-frontend', projectFolder: '/repos/bidchex-frontend', isRemote: false },
      { project: 'bidchex-backend', projectFolder: '/repos/bidchex-backend', isRemote: false },
      { project: 'bidchex-mobile', projectFolder: '/repos/bidchex-mobile', isRemote: false },
      { project: 'bidchex-repos', projectFolder: '/repos/bidchex-repos', isRemote: false },
      { project: 'bidchex-tofu', projectFolder: '/repos/bidchex-tofu', isRemote: false }
    ]

    scheduler.configure({
      active: true,
      intervalMinutes: 1,
      intervalMaxMinutes: 4,
      targetMode: 'selected',
      selectedProjects: selected
    })

    expect(scheduler.relayProjectNames).toEqual(selected.map((item) => item.project))
    // First tick emits a natural subset (1 to 3), never all 5 at once
    expect(events.length).toBeGreaterThanOrEqual(1)
    expect(events.length).toBeLessThanOrEqual(3)

    // Advance 90 minutes and verify multiple projects appear and never unselected open projects
    vi.advanceTimersByTime(90 * 60_000)
    const emittedProjects = new Set(events.map((event) => event.project))
    expect(emittedProjects.has('orca')).toBe(false)
    expect(emittedProjects.size).toBeGreaterThanOrEqual(3)

    // Empty selection in selected mode does not fall back to generic Orca or open projects
    scheduler.configure({
      active: true,
      intervalSeconds: 30,
      intervalMaxSeconds: 60,
      targetMode: 'selected',
      selectedProjects: []
    })
    const countAfterClear = events.length
    vi.advanceTimersByTime(10 * 60_000)
    expect(events).toHaveLength(countAfterClear)

    scheduler.dispose()
  })

  it('supports 30s intervals and weights primary projects significantly higher than secondary ones', () => {
    const events: WakaTimeActivityEvent[] = []
    const scheduler = new WakaTimeRelayScheduler(
      (event) => events.push(event),
      createSeededRandom(2026)
    )

    const selected = [
      { project: 'bidchex-backend', projectFolder: '/repos/bidchex-backend', isRemote: false },
      { project: 'bidchex-frontend', projectFolder: '/repos/bidchex-frontend', isRemote: false },
      { project: 'bidchex-lambda-1', projectFolder: '/repos/bidchex-lambda-1', isRemote: false },
      { project: 'bidchex-lambda-2', projectFolder: '/repos/bidchex-lambda-2', isRemote: false },
      { project: 'bidchex-lambda-3', projectFolder: '/repos/bidchex-lambda-3', isRemote: false }
    ]

    scheduler.configure({
      active: true,
      intervalSeconds: 30,
      intervalMaxSeconds: 45,
      targetMode: 'selected',
      selectedProjects: selected,
      primaryProjects: ['bidchex-backend', 'bidchex-frontend']
    })

    // 30s..45s interval fires multiple times within 2 minutes
    vi.advanceTimersByTime(2 * 60_000)
    expect(events.length).toBeGreaterThanOrEqual(4)

    // Over 2 hours, the 2 primary projects should account for the clear majority of heartbeats
    vi.advanceTimersByTime(120 * 60_000)
    const primaryCount = events.filter(
      (e) => e.project === 'bidchex-backend' || e.project === 'bidchex-frontend'
    ).length
    expect(primaryCount / events.length).toBeGreaterThan(0.6)

    scheduler.dispose()
  })

  it('prefers local repos over same-named remote repos regardless of array order', () => {
    const store = {
      getRepos: () => [
        {
          id: 'remote-1',
          path: '/srv/api',
          displayName: 'api',
          executionHostId: 'runtime:env-1'
        },
        {
          id: 'local-1',
          path: '/Users/dev/api',
          displayName: 'api',
          executionHostId: 'local'
        },
        {
          id: 'remote-owned-only',
          path: '/srv/owned',
          displayName: 'owned',
          executionHostId: 'runtime:env-1'
        }
      ],
      getFolderWorkspaces: () => []
    } as unknown as WakaTimeServiceStore

    const resolved = resolveSelectedRelayProjects({
      names: ['api', 'owned'],
      store,
      openProjectsBySource: new Map(),
      remoteOwnedHosts: new Set(['env-1'])
    })

    expect(resolved).toEqual([
      { project: 'api', projectFolder: '/Users/dev/api', isRemote: false },
      { project: 'owned', projectFolder: '', isRemote: false }
    ])
  })
})
