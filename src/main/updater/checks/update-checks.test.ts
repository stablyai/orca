import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UpdateStatus } from '#shared/updater/update-status-types'
import {
  AUTO_UPDATE_CHECK_INTERVAL_MS,
  AUTO_UPDATE_RETRY_INTERVAL_MS
} from '../lifecycle/updater-state'

const { appListeners, powerListeners } = vi.hoisted(() => ({
  appListeners: new Map<string, Set<() => void>>(),
  powerListeners: new Map<string, Set<() => void>>()
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getVersion: () => '1.5.0',
    on: (event: string, listener: () => void) => {
      const set = appListeners.get(event) ?? new Set()
      set.add(listener)
      appListeners.set(event, set)
    }
  },
  powerMonitor: {
    on: (event: string, listener: () => void) => {
      const set = powerListeners.get(event) ?? new Set()
      set.add(listener)
      powerListeners.set(event, set)
    }
  }
}))

vi.mock('../nudges/nudge-campaign', () => ({
  fetchNudge: vi.fn(() => Promise.resolve(null)),
  shouldApplyNudge: vi.fn(() => false)
}))

import { createUpdaterCollaborators } from '../updater-collaborators'

function makeHarness(initialStatus: UpdateStatus, initialLastCheckAt = 0) {
  const updater = createUpdaterCollaborators()
  let pendingNudgeId: string | null = null
  let lastCheckAt = initialLastCheckAt
  updater.settings.connect({
    getAutomaticUpdateMode: () => 'auto',
    getLastUpdateCheckAt: () => lastCheckAt,
    setLastUpdateCheckAt: (timestamp) => {
      lastCheckAt = timestamp
    }
  })
  updater.nudges.connectStore({
    getPendingUpdateNudgeId: () => pendingNudgeId,
    getDismissedUpdateNudgeId: () => null,
    setPendingUpdateNudgeId: (id) => {
      pendingNudgeId = id
    },
    setDismissedUpdateNudgeId: () => {}
  })
  updater.status.send(initialStatus)

  const beginSpy = vi.spyOn(updater.check, 'beginInBackground')
  const scheduleSpy = vi.spyOn(updater.schedule, 'scheduleIn')
  const launchSpy = vi.spyOn(updater.check, 'launch').mockResolvedValue(undefined)

  return {
    updater,
    beginSpy,
    scheduleSpy,
    launchSpy,
    setPendingNudgeId: (id: string | null) => {
      pendingNudgeId = id
    },
    setLastCheckAt: (timestamp: number) => {
      lastCheckAt = timestamp
    }
  }
}

afterEach(() => {
  appListeners.clear()
  powerListeners.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('UpdateChecks downloaded state protection and retry backoff', () => {
  it('skips routine background and wake/focus checks while an update is downloaded, even with a persisted nudge ID', () => {
    const { updater, beginSpy, scheduleSpy, setPendingNudgeId } = makeHarness({
      state: 'downloaded',
      version: '1.6.0'
    })
    // Simulate a persisted nudge ID left from the offer that already downloaded.
    setPendingNudgeId('nudge-1')

    expect(updater.checks.runInBackground()).toBe(false)
    expect(beginSpy).not.toHaveBeenCalled()

    updater.monitors.start({ lastUpdateCheckAt: Date.now() })
    scheduleSpy.mockClear()

    powerListeners.get('resume')?.forEach((fn) => fn())
    appListeners.get('browser-window-focus')?.forEach((fn) => fn())

    expect(beginSpy).not.toHaveBeenCalled()
    expect(scheduleSpy).not.toHaveBeenCalled()
    updater.schedule.clear()
  })

  it('allows background checks while downloaded for pending team policy or a newly requested nudge campaign', () => {
    const team = makeHarness({ state: 'downloaded', version: '1.6.0' })
    team.updater.schedule.markTeamPolicyCheckPending()
    expect(team.updater.checks.runInBackground()).toBe(true)
    expect(team.beginSpy).toHaveBeenCalledTimes(1)
    team.updater.check.finish()

    const nudge = makeHarness({ state: 'downloaded', version: '1.6.0' })
    nudge.updater.nudges.start('nudge-2')
    expect(nudge.updater.checks.runInBackground('nudge-2')).toBe(true)
    expect(nudge.beginSpy).toHaveBeenCalledTimes(1)
    nudge.updater.check.finish()
  })

  it('enforces retry backoff across focus and resume events until the retry deadline expires or check succeeds', () => {
    vi.useFakeTimers()
    const baseNow = 100 * 60 * 60 * 1000
    vi.setSystemTime(baseNow)

    const { updater, beginSpy, setLastCheckAt } = makeHarness(
      { state: 'idle' },
      baseNow - 7 * 60 * 60 * 1000
    )
    const runSpy = vi.spyOn(updater.checks, 'runInBackground').mockImplementation(() => {
      updater.check.beginInBackground()
      return true
    })

    // Start with a fresh timestamp so initial arm() does not fire immediately, then make check 7h overdue.
    updater.monitors.start({ lastUpdateCheckAt: baseNow })
    setLastCheckAt(baseNow - 7 * 60 * 60 * 1000)

    const fireFocusAndResume = (count: number) => {
      for (let i = 0; i < count; i += 1) {
        const listeners =
          i % 2 === 0 ? appListeners.get('browser-window-focus') : powerListeners.get('resume')
        listeners?.forEach((fn) => fn())
        if (updater.check.launchPending) {
          // Simulate a fast feed failure arming the 1h retry backoff.
          updater.check.finish()
          updater.schedule.scheduleIn(AUTO_UPDATE_RETRY_INTERVAL_MS)
        }
      }
    }

    // First focus launches 1 due check; subsequent 20 focus/resume events during backoff launch 0 early retries.
    fireFocusAndResume(21)
    expect(runSpy).toHaveBeenCalledTimes(1)
    expect(beginSpy).toHaveBeenCalledTimes(1)

    // Still inside the 1h backoff window at 59 min: zero extra retries.
    vi.advanceTimersByTime(AUTO_UPDATE_RETRY_INTERVAL_MS - 60_000)
    fireFocusAndResume(5)
    expect(runSpy).toHaveBeenCalledTimes(1)

    // Advancing past the 1h deadline expires backoff and lets the retry run, then arms the 2h backoff.
    vi.advanceTimersByTime(60_000)
    expect(runSpy).toHaveBeenCalledTimes(2)
    updater.check.finish()
    updater.schedule.scheduleIn(AUTO_UPDATE_RETRY_INTERVAL_MS)

    // At +1h (inside the 2h second backoff), focus/resume still fires 0 early retries.
    vi.advanceTimersByTime(AUTO_UPDATE_RETRY_INTERVAL_MS)
    fireFocusAndResume(5)
    expect(runSpy).toHaveBeenCalledTimes(2)

    // A successful check clears backoff, updates lastCheckAt, and re-arms the 6h timer so focus stays quiet.
    updater.schedule.recordCompletedCheck()
    updater.schedule.scheduleIn(AUTO_UPDATE_CHECK_INTERVAL_MS)
    fireFocusAndResume(5)
    expect(runSpy).toHaveBeenCalledTimes(2)

    // Still quiet just before the 6h cadence elapses, then runs once at 6h.
    vi.advanceTimersByTime(AUTO_UPDATE_CHECK_INTERVAL_MS - 1_000)
    fireFocusAndResume(3)
    expect(runSpy).toHaveBeenCalledTimes(2)

    vi.advanceTimersByTime(1_000)
    expect(runSpy).toHaveBeenCalledTimes(3)
    updater.schedule.clear()
  })
})
