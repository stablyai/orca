import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UpdateStatus } from '#shared/updater/update-status-types'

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

function makeHarness(initialStatus: UpdateStatus) {
  const updater = createUpdaterCollaborators()
  let pendingNudgeId: string | null = null
  updater.settings.connect({
    getAutomaticUpdateMode: () => 'auto',
    getLastUpdateCheckAt: () => 0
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
    }
  }
}

afterEach(() => {
  appListeners.clear()
  powerListeners.clear()
  vi.restoreAllMocks()
})

describe('UpdateChecks downloaded state protection', () => {
  it('skips routine background and wake/focus checks while an update is downloaded', () => {
    const { updater, beginSpy, scheduleSpy } = makeHarness({
      state: 'downloaded',
      version: '1.6.0'
    })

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

  it('still allows background checks while downloaded for pending team policy or active nudge', () => {
    const team = makeHarness({ state: 'downloaded', version: '1.6.0' })
    team.updater.schedule.markTeamPolicyCheckPending()
    expect(team.updater.checks.runInBackground()).toBe(true)
    expect(team.beginSpy).toHaveBeenCalledTimes(1)
    team.updater.check.finish()

    const nudge = makeHarness({ state: 'downloaded', version: '1.6.0' })
    nudge.setPendingNudgeId('nudge-1')
    expect(nudge.updater.checks.runInBackground()).toBe(true)
    expect(nudge.beginSpy).toHaveBeenCalledTimes(1)
    nudge.updater.check.finish()
  })
})
