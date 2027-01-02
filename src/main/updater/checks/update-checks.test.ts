import { afterEach, expect, it, vi } from 'vitest'
import { AUTO_UPDATE_HOURLY_CHECK_INTERVAL_MS } from '#shared/updater/automatic-update-mode'
import type { UpdateStatus } from '#shared/updater/update-status-types'
import * as S from '../lifecycle/updater-state'
const { appBus, powerBus, N } = await vi.hoisted(async () => {
  const { EventEmitter: E } = await import('node:events')
  return { appBus: new E(), powerBus: new E(), N: async () => null }
})
vi.mock('electron', () => ({
  app: Object.assign(appBus, { isPackaged: true, getVersion: () => '1.5.0' }),
  powerMonitor: powerBus
}))
vi.mock('../nudges/nudge-campaign', () => ({ fetchNudge: N, shouldApplyNudge: () => false }))
import { createUpdaterCollaborators } from '../updater-collaborators'
const DL: UpdateStatus = { state: 'downloaded', version: '1.6.0' }
const [CHECK, HOURLY, RETRY] = [
  S.AUTO_UPDATE_CHECK_INTERVAL_MS,
  AUTO_UPDATE_HOURLY_CHECK_INTERVAL_MS,
  S.AUTO_UPDATE_RETRY_INTERVAL_MS
]
const active: ReturnType<typeof createUpdaterCollaborators>[] = []
const noop = () => {}
function makeHarness(
  status: UpdateStatus,
  last = 0,
  extraSettings: Partial<
    Parameters<ReturnType<typeof createUpdaterCollaborators>['settings']['connect']>[0]
  > = {}
) {
  const u = createUpdaterCollaborators()
  active.push(u)
  const st: { nudge: string | null; last: number } = { nudge: null, last }
  const mode = () => 'auto' as const
  const s1 = { getAutomaticUpdateMode: mode, getLastUpdateCheckAt: () => st.last }
  u.settings.connect({
    ...s1,
    setLastUpdateCheckAt: (ts) => void (st.last = ts ?? 0),
    ...extraSettings
  })
  const n1 = { getPendingUpdateNudgeId: () => st.nudge, getDismissedUpdateNudgeId: () => null }
  const setN = (id: string | null) => void (st.nudge = id)
  u.nudges.connectStore({ ...n1, setPendingUpdateNudgeId: setN, setDismissedUpdateNudgeId: noop })
  u.status.send(status)
  vi.spyOn(u.check, 'launch').mockResolvedValue(undefined)
  const beginSpy = vi.spyOn(u.check, 'beginInBackground')
  const schedSpy = vi.spyOn(u.schedule, 'scheduleIn')
  return { u, st, beginSpy, schedSpy }
}
afterEach(() => {
  active.splice(0).forEach((u) => u.schedule.clear())
  appBus.removeAllListeners()
  powerBus.removeAllListeners()
  vi.useRealTimers()
  vi.restoreAllMocks()
})
it('blocks routine/persisted-nudge checks while downloaded but allows team policy and new nudges', () => {
  const { u, st, beginSpy, schedSpy } = makeHarness(DL)
  st.nudge = 'nudge-1'
  expect([u.checks.runInBackground(), beginSpy.mock.calls.length]).toEqual([false, 0])
  u.monitors.start({ lastUpdateCheckAt: Date.now() })
  schedSpy.mockClear()
  powerBus.emit('resume')
  appBus.emit('browser-window-focus')
  expect([beginSpy.mock.calls.length, schedSpy.mock.calls.length]).toEqual([0, 0])
  const allow = (prep: (c: typeof u) => void, id?: string) => {
    const h = makeHarness(DL)
    prep(h.u)
    expect([h.u.checks.runInBackground(id), h.beginSpy.mock.calls.length]).toEqual([true, 1])
    h.u.check.finish()
  }
  allow((c) => c.schedule.markTeamPolicyCheckPending())
  allow((c) => c.nudges.start('nudge-2'), 'nudge-2')
})
it('enforces retry backoff across focus and resume events until expiry or success', () => {
  vi.useFakeTimers()
  const baseNow = 100 * 3_600_000
  vi.setSystemTime(baseNow)
  const { u, st, beginSpy } = makeHarness({ state: 'idle' }, baseNow - 7 * 3_600_000)
  const begin = () => (u.check.beginInBackground(), true)
  const runSpy = vi.spyOn(u.checks, 'runInBackground').mockImplementation(begin)
  u.monitors.start({ lastUpdateCheckAt: baseNow })
  st.last = baseNow - 7 * 3_600_000
  const step = (ms: number, n: number, calls: number) => {
    vi.advanceTimersByTime(ms)
    for (let i = 0; i < n; i += 1) {
      ;(i % 2 ? powerBus : appBus).emit(i % 2 ? 'resume' : 'browser-window-focus')
      if (u.check.launchPending) {
        u.check.finish()
        u.schedule.scheduleIn(RETRY)
      }
    }
    expect(runSpy).toHaveBeenCalledTimes(calls)
  }
  step(0, 21, 1)
  expect(beginSpy).toHaveBeenCalledTimes(1)
  step(RETRY - 60_000, 5, 1)
  step(60_000, 0, 2)
  u.check.finish()
  u.schedule.scheduleIn(RETRY)
  step(RETRY, 5, 2)
  u.schedule.recordCompletedCheck()
  u.schedule.scheduleIn(CHECK)
  step(0, 5, 2)
  step(HOURLY - 1_000, 3, 2)
  step(1_000, 0, 3)
})
it('checks hourly for plain stable, keeps 6h when delayed or offering, and still retries failures after 1h', () => {
  vi.useFakeTimers()
  const baseNow = 100 * 3_600_000
  vi.setSystemTime(baseNow)
  const plain = makeHarness({ state: 'idle' }, baseNow)
  const plainRuns = vi.spyOn(plain.u.checks, 'runInBackground').mockImplementation(() => {
    plain.u.schedule.recordCompletedCheck()
    plain.u.schedule.scheduleIn(CHECK)
    return true
  })
  plain.u.monitors.start({ lastUpdateCheckAt: baseNow })
  vi.advanceTimersByTime(HOURLY - 1_000)
  expect(plainRuns).toHaveBeenCalledTimes(0)
  vi.advanceTimersByTime(1_000)
  expect(plainRuns).toHaveBeenCalledTimes(1)
  // First failure after hourly routine checks still retries after 1h, not 2h.
  plainRuns.mockImplementation(() => {
    plain.u.schedule.scheduleIn(RETRY)
    return true
  })
  plain.u.schedule.scheduleIn(RETRY)
  vi.advanceTimersByTime(RETRY - 1_000)
  expect(plainRuns).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(1_000)
  expect(plainRuns).toHaveBeenCalledTimes(2)
  vi.advanceTimersByTime(RETRY)
  expect(plainRuns).toHaveBeenCalledTimes(2)
  vi.advanceTimersByTime(RETRY)
  expect(plainRuns).toHaveBeenCalledTimes(3)

  const delayed = makeHarness({ state: 'idle' }, baseNow, { getUpdateDelayDays: () => 7 })
  const delayedRuns = vi.spyOn(delayed.u.checks, 'runInBackground').mockReturnValue(true)
  delayed.u.monitors.start({ lastUpdateCheckAt: Date.now() })
  vi.advanceTimersByTime(CHECK - 1_000)
  expect(delayedRuns).toHaveBeenCalledTimes(0)
  vi.advanceTimersByTime(1_000)
  expect(delayedRuns).toHaveBeenCalledTimes(1)

  const waiting = makeHarness({ state: 'available', version: '1.6.0', changelog: null }, Date.now())
  const waitingRuns = vi.spyOn(waiting.u.checks, 'runInBackground').mockReturnValue(true)
  waiting.u.monitors.start({ lastUpdateCheckAt: Date.now() })
  vi.advanceTimersByTime(CHECK - 1_000)
  expect(waitingRuns).toHaveBeenCalledTimes(0)
  vi.advanceTimersByTime(1_000)
  expect(waitingRuns).toHaveBeenCalledTimes(1)
})
