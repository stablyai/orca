import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WakaTimeActivityEvent } from '../../shared/wakatime/wakatime-types'
import { WakaTimeRelayScheduler } from './wakatime-relay-scheduler'

describe('WakaTimeRelayScheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('emits immediately for every open project and repeats on the configured interval', () => {
    const events: WakaTimeActivityEvent[] = []
    const scheduler = new WakaTimeRelayScheduler((event) => events.push(event))

    scheduler.setOpenProjects([
      { project: 'orca', projectFolder: '/repos/orca', branch: 'pster-main', isRemote: false },
      { project: 'api', projectFolder: '/repos/api', branch: 'main', isRemote: true }
    ])
    scheduler.configure({ active: true, intervalMinutes: 2 })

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

    scheduler.configure({ active: false, intervalMinutes: 2 })
    vi.advanceTimersByTime(10 * 60_000)
    expect(events).toHaveLength(4)
    scheduler.dispose()
  })

  it('emits an Orca app heartbeat when no projects have open tabs', () => {
    const events: WakaTimeActivityEvent[] = []
    const scheduler = new WakaTimeRelayScheduler((event) => events.push(event))

    scheduler.configure({ active: true, intervalMinutes: 1 })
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
})
