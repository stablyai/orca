import { afterEach, expect, it, vi } from 'vitest'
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
import { ReleaseFeedPin } from '../releases/release-feed-pin'
import { createUpdaterCollaborators } from '../updater-collaborators'
const DL: UpdateStatus = { state: 'downloaded', version: '1.6.0' }
const HOUR = 3_600_000
const [CHECK, RETRY] = [S.AUTO_UPDATE_CHECK_INTERVAL_MS, S.AUTO_UPDATE_RETRY_INTERVAL_MS]
const active: ReturnType<typeof createUpdaterCollaborators>[] = []
function makeHarness(status: UpdateStatus, last = 0, delayDays?: number) {
  const u = createUpdaterCollaborators()
  active.push(u)
  const st: { nudge: string | null; dismissed: string | null; last: number } = {
    nudge: null,
    dismissed: null,
    last
  }
  const mode = () => 'auto' as const
  const s1 = { getAutomaticUpdateMode: mode, getLastUpdateCheckAt: () => st.last }
  u.settings.connect({
    ...s1,
    setLastUpdateCheckAt: (ts) => void (st.last = ts ?? 0),
    ...(delayDays === undefined ? {} : { getUpdateDelayDays: () => delayDays })
  })
  const n1 = {
    getPendingUpdateNudgeId: () => st.nudge,
    getDismissedUpdateNudgeId: () => st.dismissed
  }
  const setN = (id: string | null) => void (st.nudge = id)
  const setDismissed = (id: string | null) => void (st.dismissed = id)
  u.nudges.connectStore({
    ...n1,
    setPendingUpdateNudgeId: setN,
    setDismissedUpdateNudgeId: setDismissed
  })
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
  step(HOUR - 1_000, 3, 2)
  step(1_000, 0, 3)
})
it('checks hourly for regular stable, keeps 6h when delayed or offering, and still retries failures after 1h', () => {
  vi.useFakeTimers()
  vi.setSystemTime(100 * HOUR)
  const offer: UpdateStatus = { state: 'available', version: '1.6.0', changelog: null }
  const cases: [UpdateStatus, number | undefined, number, UpdateStatus?][] = [
    [{ state: 'idle' }, undefined, 1],
    [{ state: 'idle' }, 7, 6],
    [offer, undefined, 6],
    [{ state: 'idle' }, undefined, 6, offer]
  ]
  for (const [status, delayDays, hours, arriving] of cases) {
    const now = Date.now()
    const { u } = makeHarness(status, now, delayDays)
    const runSpy = vi.spyOn(u.checks, 'runInBackground').mockReturnValue(true)
    u.monitors.start({ lastUpdateCheckAt: now })
    expect(u.schedule.isRetryBackoffActive()).toBe(false)
    if (arriving) {
      u.status.send(arriving)
    }
    vi.advanceTimersByTime(hours * HOUR - 1)
    expect(runSpy).toHaveBeenCalledTimes(0)
    vi.advanceTimersByTime(1)
    expect(runSpy).toHaveBeenCalledTimes(1)
    if (hours === 1) {
      u.schedule.scheduleIn(RETRY)
      vi.advanceTimersByTime(HOUR - 1)
      expect(runSpy).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(1)
      expect(runSpy).toHaveBeenCalledTimes(2)
    }
    u.schedule.clear()
  }
})
it.each([1, 6])(
  'wakes for a held release exactly %ih away, whatever was checked since',
  (hours) => {
    vi.useFakeTimers()
    vi.setSystemTime(100 * HOUR)
    const { u } = makeHarness({ state: 'idle' }, Date.now(), 7)
    const runSpy = vi.spyOn(u.checks, 'runInBackground').mockReturnValue(true)
    const attemptId = u.check.beginInBackground()
    const availableAt = new Date(Date.now() + hours * HOUR - 5 * 60_000).toISOString()
    u.check.recordDelayedUpdate({
      version: '1.6.0',
      releasedAt: availableAt,
      availableAt,
      delayDays: 7
    })
    u.results.settleHeld(attemptId)
    expect(u.schedule.isRetryBackoffActive()).toBe(false)
    vi.advanceTimersByTime((hours * HOUR) / 2)
    u.schedule.recordCompletedCheck()
    vi.advanceTimersByTime((hours * HOUR) / 2 - 1)
    expect(runSpy).toHaveBeenCalledTimes(0)
    vi.advanceTimersByTime(1)
    expect(runSpy).toHaveBeenCalledTimes(1)
  }
)
it('closing an old error leaves a starting check and its nudge alone', async () => {
  const { u, st } = makeHarness({ state: 'error', message: 'Network timeout' })
  let finishPin = (): void => {}
  const pin = new Promise<'ready'>((resolve) => (finishPin = () => resolve('ready')))
  vi.spyOn(ReleaseFeedPin.prototype, 'pinDefault').mockReturnValue(pin)
  u.nudges.start('nudge-1')
  expect(u.checks.runInBackground('nudge-1')).toBe(true)
  u.status.dismissError()
  expect(u.status.current).toEqual({ state: 'idle' })
  finishPin()
  await pin
  await Promise.resolve()
  expect(u.check.launch).toHaveBeenCalledTimes(1)
  expect(st).toMatchObject({ nudge: 'nudge-1', dismissed: null })
  u.check.finish()
})
it('closing an older offer late leaves a newer deferred campaign to be shown', () => {
  const { u, st } = makeHarness({ state: 'idle' })
  const offer = (version: string): void =>
    u.status.send({ state: 'available', version, changelog: null })
  u.nudges.start('nudge-a')
  u.nudges.setActive('nudge-a')
  offer('1.6.0')
  expect(u.status.current).toMatchObject({ version: '1.6.0', activeNudgeId: 'nudge-a' })

  u.nudges.start('nudge-b')
  u.nudges.setActive('nudge-b')
  u.check.setFeedFallbacks(null, '1.7.0')
  offer('1.7.0')
  expect(u.status.current).not.toHaveProperty('activeNudgeId')
  u.nudges.dismiss('nudge-a')
  expect(st).toMatchObject({ nudge: 'nudge-b', dismissed: null })

  u.nudges.dismiss('nudge-b')
  expect(st).toMatchObject({ nudge: null, dismissed: 'nudge-b' })
})
