import { afterEach, expect, it, vi } from 'vitest'
import type { ChangelogData, UpdateStatus } from '#shared/updater/update-status-types'
import type { AppUpdateOutcome as O } from '#shared/telemetry/schemas/telemetry-app-event-schemas'
import type * as ElectronUpdaterLoader from '../electron-updater-loader'
import type * as MeteredNetwork from './metered-network'
const { dl, chkFn, bus, metered, m, N } = await vi.hoisted(async () => {
  const { EventEmitter: E } = await import('node:events')
  const [fn, F, N, P] = [vi.fn, () => false, () => null, () => Promise.resolve()]
  const dl = fn<(t?: { cancelled?: boolean }) => Promise<string[]>>()
  const chkFn = fn<() => Promise<unknown>>(() => Promise.resolve())
  const metered = fn<() => Promise<boolean>>(() => Promise.resolve(false))
  const bus = Object.assign(new E(), {
    autoInstallOnAppQuit: false,
    checkForUpdates: chkFn,
    downloadUpdate: dl,
    setFeedURL: fn()
  })
  const app = { isPackaged: true, getVersion: () => '1.5.0', on: fn(), prependListener: fn() }
  const m1 = { beginMacUpdateDownload: fn(), isMacInstallerReady: F, isMacInstallRequested: F }
  const m2 = { abandonDeferredMacInstall: fn(), registerMacUpdaterEvents: fn() }
  const m = [
    { app, autoUpdater: new E(), powerMonitor: { on: fn() } },
    { prestageBunAotRuntimeForUpdate: P },
    { isExternallyManagedLinuxInstall: async () => false },
    { ...m1, ...m2, resetMacInstallState: fn() }
  ]
  return { dl, chkFn, bus, metered, m, N }
})
vi.mock('electron', () => m[0])
vi.mock('../../bun-runtime/bun-aot-runtime-lifecycle', () => m[1])
vi.mock('../linux-package/linux-update-package-type', () => m[2])
vi.mock('../mac-install/shipit-leftover-recovery', () => ({ prepareThisProcessShipItStaging: N }))
vi.mock('../mac-install/updater-mac-install', () => m[3])
vi.mock('./electron-updater-proxy-session', () => ({ prepareElectronUpdaterProxySession: vi.fn() }))
vi.mock('./metered-network', async (importOriginal) => ({
  ...(await importOriginal<typeof MeteredNetwork>()),
  isMeteredNetwork: metered
}))
vi.mock('../electron-updater-loader', async (importOriginal) => ({
  ...(await importOriginal<typeof ElectronUpdaterLoader>()),
  loadElectronAutoUpdater: () => bus
}))
import { createUpdaterCollaborators } from '../updater-collaborators'
import { registerAutoUpdaterHandlers } from '../updater-events'
import { createUpdaterHandlerContext } from '../updater-handler-context'
import { ReleaseFeedPin } from '../releases/release-feed-pin'
import { METERED_RECHECK_COOLDOWN_MS } from './metered-network'
import { AUTO_DOWNLOAD_STALL_TIMEOUT_MS as STALL, setUpdaterOutcomeSink } from './updater-state'
type Token = { cancelled?: boolean } | undefined
type Impl = (t?: Token) => Promise<string[]>
type Opts = Parameters<ReturnType<typeof createUpdaterCollaborators>['settings']['connect']>[0]
type Out = (t: O['trigger'], r: O['result'], w: O['reason']) => O
const u0 = 'https://github.com/stablyai/orca/releases/tag/v1.6.0'
const rel = { title: 'Orca 1.6.0', description: 'Improvements', releaseNotesUrl: u0 }
const CL: ChangelogData = { release: rel, releasesBehind: 1 }
const [MIB, bg] = [1024 * 1024, { eligible: true, backgroundCheck: true }]
const done = { state: 'downloaded' as const, version: '1.6.0' }
const d0 = { state: 'downloading' as const, percent: 0, version: '1.6.0' }
const avail = (v = '1.6.0') => ({ state: 'available' as const, version: v, changelog: CL })
const autoAvail = (v = '1.6.0') => ({ ...avail(v), automaticDownload: true })
const dlOut: Out = (trigger, result, reason) => ({ stage: 'download', trigger, result, reason })
const bgOut = (r: O['result'], w: O['reason']) => dlOut('background', r, w)
const [ok, fail] = [() => Promise.resolve<string[]>([]), () => Promise.reject(new Error('reset'))]
const flush = () =>
  Promise.resolve()
    .then(() => {})
    .then(() => {})
    .then(() => {})
const run = (...a: unknown[]) => a.length
const [never, st] = [() => new Promise<string[]>(() => {}), () => u!.status.current]
const [adv, man] = [(ms: number) => vi.advanceTimersByTime(ms), () => u!.downloads.download(false)]
const [rev, tc] = [() => u!.downloads.revealSuppressedOffer(), () => vi.getTimerCount()]
const pub = (s: UpdateStatus) => u!.downloads.publishProgress(s)
const n = (f: { mock: { calls: unknown[] } }) => f.mock.calls.length
const eq = (a: unknown, b: unknown) => expect(a).toEqual(b)
const match = (a: unknown, b: object) => expect(a).toMatchObject(b)
let u: ReturnType<typeof createUpdaterCollaborators> | null = null
let [tokens, outcomes]: [Token[], O[]] = [[], []]
let [installSpy, errSpy]: ReturnType<typeof vi.spyOn>[] = []
let drop!: (msg?: string) => Promise<void>
const offer = (v = '1.6.0') => run(u!.available.offer(v), u!.downloads.publishOffer(avail(v), bg))
const step = async (v = '1.6.0') => (offer(v), await flush())
const prog = (d: number, t: number, p: number) =>
  bus.emit('download-progress', { delta: d, transferred: t, percent: p })
const originalPlatform = process.platform
function make(impl: Impl, opts?: Opts) {
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  run(vi.useFakeTimers(), u?.downloads.dispose(), bus.removeAllListeners())
  run((bus.autoInstallOnAppQuit = false), (tokens = []), (outcomes = []))
  dl.mockReset().mockImplementation((t) => (tokens.push(t), impl(t)))
  chkFn.mockReset().mockResolvedValue(undefined)
  metered.mockReset().mockResolvedValue(false)
  setUpdaterOutcomeSink((o) => outcomes.push(o))
  u = createUpdaterCollaborators()
  u.settings.connect({ getAutomaticUpdateMode: () => 'auto', ...opts })
  u.quitTimeInstall.setSupported(true)
  registerAutoUpdaterHandlers(createUpdaterHandlerContext(u.feed.autoUpdater(), u))
  ;[installSpy, errSpy] = [vi.spyOn(u.installs, 'request'), vi.spyOn(u.status, 'sendError')]
}
function makeDefer(next: Impl, opts?: Opts) {
  let [rej, calls] = [(_e: Error) => {}, 0]
  const p = new Promise<string[]>((_, r) => (rej = r))
  drop = (msg = 'cancelled') => (rej(new Error(msg)), flush())
  make((t) => (++calls === 1 ? p : next(t)), opts)
  return p
}
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform })
  run(u?.downloads.dispose(), u?.schedule.clear(), (u = null), bus.removeAllListeners())
  run(setUpdaterOutcomeSink(null), vi.useRealTimers(), vi.restoreAllMocks())
})
it('handles background completion, macOS Squirrel errors, retries, and manual/notify reveal', async () => {
  await (make(ok), step())
  const dlSt = { ...done, automaticDownload: true }
  run(pub(done), eq([n(installSpy), st(), outcomes], [0, dlSt, [bgOut('succeeded', 'none')]]))
  await (make(ok), step())
  const p100 = { ...d0, percent: 100 }
  run(u!.macStaging.start('1.6.0'), pub(p100), match(st(), p100), u!.macStaging.finish())
  bus.emit('error', new Error('Code signature validation failed'))
  eq([n(errSpy), st(), outcomes], [0, autoAvail(), [bgOut('failed', 'download_error')]])
  let bad = true
  make(() => (bad ? fail() : ok()))
  const chk = async (c: number, s: object) => (
    await step(),
    eq([n(dl), n(errSpy), st()], [c, 0, s])
  )
  await chk(1, autoAvail())
  await chk(2, avail())
  await chk(2, avail())
  eq(outcomes.filter((o) => o.result === 'failed' && o.reason === 'download_error').length, 2)
  await step('1.7.0')
  const after17 = (eq([st(), (rev(), st())], [autoAvail('1.7.0'), avail('1.7.0')]), n(dl))
  await ((bad = false), step('1.6.0'))
  eq([after17, (pub(done), n(dl)), st().state], [3, 4, 'downloaded'])
  await (make(fail), step())
  const manOpt = { eligible: true, backgroundCheck: false }
  eq([st(), (u!.downloads.publishOffer(avail(), manOpt), st())], [autoAvail(), avail()])
  let mode: 'auto' | 'notify' = 'auto'
  const mOpt = { getAutomaticUpdateMode: () => mode }
  makeDefer(never, mOpt)
  await step()
  const [before, mid] = [st().state, ((mode = 'notify'), rev(), st().state)]
  await drop('network reset')
  eq([before, mid, st()], ['downloading', 'downloading', avail()])
  await ((mode = 'auto'), make(fail, mOpt), step())
  eq([st(), ((mode = 'notify'), rev(), st())], [autoAvail(), avail()])
})
it('enforces stall watchdog on duplicate/late progress and resets on differential-to-full fallback', async () => {
  const [stalled, m4] = [bgOut('failed', 'download_stalled'), STALL - 60_000]
  makeDefer(never)
  await step()
  const mid = (run(adv(m4), prog(1024, 1024, 25), adv(m4)), st().state)
  run(prog(0, 1024, 25), adv(60_000))
  eq([mid, tokens[0]?.cancelled, st(), outcomes], ['downloading', true, autoAvail(), [stalled]])
  const late = (prog(512, 1536, 40), st())
  await drop()
  await step()
  run(adv(STALL), eq([late, st()], [autoAvail(), avail()]))
  make(never)
  await step()
  run(prog(80 * MIB, 80 * MIB, 80), adv(m4), prog(0, 2 * MIB, 2))
  const kept = st()
  run(prog(0, 0, 0), adv(60_000))
  eq(
    [kept, tokens[0]?.cancelled, st(), outcomes],
    [{ ...d0, percent: 80, automaticDownload: true }, true, autoAvail(), [stalled]]
  )
  make(never)
  await step()
  run(prog(80 * MIB, 80 * MIB, 80), adv(60_000), prog(0, 0, 0))
  ;[1, 2, 3, 4, 5, 6].map((i) => run(adv(60_000), prog(2 * MIB, i * 2 * MIB, i * 2)))
  eq([tokens[0]?.cancelled, st()], [false, { ...d0, percent: 12, automaticDownload: true }])
  run(adv(m4), prog(0, 12 * MIB, 12), adv(60_000))
  eq([tokens[0]?.cancelled, st(), outcomes], [true, autoAvail(), [stalled]])
})
it.each(['after-retry', 'before-retry'] as const)('manual Retry watchdog (%s)', async (order) => {
  makeDefer(never)
  await step()
  run(adv(STALL), eq([tokens[0]?.cancelled, st().state], [true, 'available']))
  const after = () => run(man(), eq([st().state, n(dl)], ['downloading', 1]), prog(512, 512, 50))
  run(order === 'after-retry' && run(after(), match(st(), d0)))
  await drop()
  run(order === 'before-retry' && run(man(), eq(tc(), 1)))
  run(eq(n(dl), 2), match(st(), d0), adv(STALL))
  const got = [tokens[1]?.cancelled, st().state, tc(), outcomes.at(-1)]
  eq(got, [true, 'error', 0, dlOut('manual', 'failed', 'download_stalled')])
})
it('keeps zero waiters across 10 expired retries, policy withdrawal, and Linux manual-install finish', async () => {
  const p = makeDefer(ok)
  const [thenSpy, catchSpy] = [vi.spyOn(p, 'then'), vi.spyOn(p, 'catch')]
  await step()
  run(adv(STALL), eq([n(thenSpy), n(catchSpy), st().state], [1, 0, 'available']))
  const ok0 = ['downloading', 'error', 0]
  Array.from({ length: 10 }, () => eq([(man(), st().state), (adv(STALL), st().state), tc()], ok0))
  await (eq([n(dl), n(thenSpy), n(catchSpy)], [1, 1, 0]), drop('late cancel'))
  eq([n(dl), (man(), n(dl))], [1, 2])
  let disabled = false
  const pol = { disableUpdates: true, orgIds: ['org-1'] }
  const polErr = { state: 'error', messageCode: 'teamUpdatePolicy' }
  makeDefer(never, { getTeamUpdatePolicy: () => (disabled ? pol : undefined) })
  await step()
  const start = st().state
  run((disabled = true), u!.monitors.applyTeamPolicyChange(pol), match(st(), polErr))
  await (adv(STALL + 1000), drop('aborted'))
  run(prog(512, 512, 50), match(st(), polErr), eq([start, outcomes.length], ['downloading', 0]))
  run((disabled = false), dl.mockResolvedValueOnce([]))
  await step('1.7.0')
  match(st(), { state: 'downloading', version: '1.7.0' })
  await (make(ok), u!.available.offer('1.6.0'), u!.status.send(avail()), man(), Promise.resolve())
  const active = () => u!.downloads.hasActiveDownloadAttempt()
  eq([active(), tc()], [true, 1])
  const r1 = { kind: 'linux-package-install', packageType: 'deb' } as const
  const r2 = { reason: 'manual-install-required', version: '1.6.0' } as const
  const m1 = { state: 'error', message: 'Install the downloaded package manually.' } as const
  const mSt = { ...m1, messageCode: 'linuxPackageManualInstall', recovery: { ...r1, ...r2 } }
  let during: boolean | undefined
  const sendSpy = vi.spyOn(u!.status, 'send').mockImplementationOnce((s, o) => {
    return ((during = active()), Object.getPrototypeOf(u!.status).send.call(u!.status, s, o))
  })
  run(pub(mSt), eq([sendSpy.mock.calls[0]?.[0], st()], [mSt, mSt]))
  eq([during, active(), tokens[0]?.cancelled, tc()], [false, false, false, 0])
  run(adv(STALL + 60_000), eq([st(), n(errSpy), outcomes.length], [mSt, 0, 0]))
})
it('probes metered networks at most once per release without burning retries, while manual and team updates bypass', async () => {
  make(fail)
  metered.mockResolvedValue(true)
  // 10 sequential settled metered offers for 1.6.0 probe once and emit one deferral.
  for (let i = 0; i < 10; i += 1) {
    await step('1.6.0')
  }
  eq([n(metered), n(dl), st()], [1, 0, avail('1.6.0')])
  eq(outcomes, [bgOut('deferred', 'metered_network')])
  // Manual download bypasses the metered probe even on a metered network.
  dl.mockReset().mockImplementation(never)
  man()
  eq([n(metered), n(dl), st().state], [1, 1, 'downloading'])
  // A newer version resets the metered deferral, probes once, and preserves the 2-attempt budget.
  make(fail)
  metered.mockResolvedValue(true)
  await step('1.6.0')
  eq([n(metered), n(dl)], [1, 0])
  metered.mockResolvedValue(false)
  await step('1.7.0')
  await step('1.7.0')
  await step('1.7.0')
  eq([n(metered), n(dl)], [3, 2])
  // Team-required updates bypass the metered probe.
  const reqPolicy = { minimumVersion: '1.6.0', orgIds: ['org-1'] }
  make(never, { getTeamUpdatePolicy: () => reqPolicy })
  metered.mockResolvedValue(true)
  u!.teamRules.pinApprovedFeed('https://example.test/v1.6.0', reqPolicy, ['v1.6.0'])
  offer()
  eq([n(metered), n(dl), st().state], [0, 1, 'downloading'])
})
it('recovers automatic downloads for the same version after cooldown or Notify to Auto without spamming telemetry', async () => {
  make(never)
  metered.mockResolvedValue(true)
  await step('1.6.0')
  eq(
    [n(metered), n(dl), st(), outcomes],
    [1, 0, avail('1.6.0'), [bgOut('deferred', 'metered_network')]]
  )
  // Duplicate offers before cooldown elapses stay coalesced.
  adv(METERED_RECHECK_COOLDOWN_MS - 1)
  await step('1.6.0')
  eq([n(metered), n(dl), outcomes.length], [1, 0, 1])
  // After cooldown while still metered: probes once without flickering or duplicating telemetry, then coalesces again.
  let resolveProbe!: (v: boolean) => void
  metered.mockImplementationOnce(() => new Promise<boolean>((r) => (resolveProbe = r)))
  adv(1)
  offer('1.6.0')
  eq(st(), avail('1.6.0'))
  resolveProbe(true)
  await flush()
  eq([n(metered), n(dl), st(), outcomes.length], [2, 0, avail('1.6.0'), 1])
  await step('1.6.0')
  eq([n(metered), n(dl), outcomes.length], [2, 0, 1])
  // After cooldown once unmetered: automatically downloads the same deferred version.
  metered.mockResolvedValue(false)
  adv(METERED_RECHECK_COOLDOWN_MS)
  await step('1.6.0')
  eq([n(metered), n(dl), outcomes.length], [3, 1, 1])
  match(st(), { state: 'downloading', version: '1.6.0', automaticDownload: true })
  // Notify -> Auto rechecks within cooldown: still metered stays deferred without duplicate telemetry; unmetered downloads.
  let mode: 'auto' | 'notify' = 'auto'
  make(never, { getAutomaticUpdateMode: () => mode })
  metered.mockResolvedValue(true)
  await step('1.6.0')
  eq([n(metered), n(dl), outcomes.length], [1, 0, 1])
  mode = 'notify'
  rev()
  mode = 'auto'
  u!.downloads.downloadOfferAutomatically({ recheckMetered: true })
  await flush()
  eq([n(metered), n(dl), st(), outcomes.length], [2, 0, avail('1.6.0'), 1])
  mode = 'notify'
  rev()
  metered.mockResolvedValue(false)
  mode = 'auto'
  u!.downloads.downloadOfferAutomatically({ recheckMetered: true })
  await flush()
  eq([n(metered), n(dl), outcomes.length], [3, 1, 1])
  match(st(), { state: 'downloading', version: '1.6.0', automaticDownload: true })
})
it('restores visible offer on auto-to-notify mid-probe and ignores stale or withdrawn probes', async () => {
  let resolveProbe!: (v: boolean) => void
  for (const probeResult of [true, false]) {
    let mode: 'auto' | 'notify' = 'auto'
    make(never, { getAutomaticUpdateMode: () => mode })
    metered.mockImplementationOnce(() => new Promise<boolean>((r) => (resolveProbe = r)))
    offer()
    eq(st(), autoAvail())
    mode = 'notify'
    resolveProbe(probeResult)
    await flush()
    eq([n(dl), st(), outcomes.length], [0, avail(), 0])
  }
  make(never)
  metered.mockImplementationOnce(() => new Promise<boolean>((r) => (resolveProbe = r)))
  offer()
  u!.available.clear()
  u!.status.send({ state: 'idle' })
  resolveProbe(true)
  await flush()
  eq([n(dl), st(), outcomes.length], [0, { state: 'idle' }, 0])
  // Manual download starting mid-probe wins and ignores a later metered result.
  make(never)
  metered.mockImplementationOnce(() => new Promise<boolean>((r) => (resolveProbe = r)))
  offer()
  man()
  resolveProbe(true)
  await flush()
  eq([n(dl), st().state, outcomes.length], [1, 'downloading', 0])
  // Policy withdrawal mid-probe keeps the policy error instead of restoring available.
  const policy = { disableUpdates: true, orgIds: ['org-1'] }
  let disabled = false
  make(never, { getTeamUpdatePolicy: () => (disabled ? policy : undefined) })
  metered.mockImplementationOnce(() => new Promise<boolean>((r) => (resolveProbe = r)))
  offer()
  disabled = true
  u!.monitors.applyTeamPolicyChange(policy)
  resolveProbe(true)
  await flush()
  match(st(), { state: 'error', messageCode: 'teamUpdatePolicy' })
  eq([n(dl), outcomes.length], [0, 0])
})
it('does not strand launchPending when a background check overlaps a metered probe or non-checking status', async () => {
  for (const probeResult of [true, false]) {
    let resolveProbe!: (v: boolean) => void
    let resolvePreflight!: (v: 'ready' | 'not-available') => void
    make(never)
    metered.mockImplementationOnce(() => new Promise<boolean>((r) => (resolveProbe = r)))
    chkFn.mockImplementation(async () => {
      bus.emit('checking-for-update')
      bus.emit('update-not-available', { version: '1.5.0' })
    })
    offer()
    eq(st(), autoAvail())
    vi.spyOn(ReleaseFeedPin.prototype, 'pinDefault').mockImplementationOnce(
      () => new Promise<'ready' | 'not-available'>((r) => (resolvePreflight = r))
    )
    u!.nudges.start('nudge-overlap')
    eq([u!.checks.runInBackground('nudge-overlap'), u!.check.launchPending], [true, true])
    resolveProbe(probeResult)
    await flush()
    // Metered probe must not clobber the overlapping check or settle its nudge prematurely.
    eq(
      [u!.check.launchPending, u!.nudges.isAwaitingOutcome, n(dl), outcomes.length],
      [true, true, 0, 0]
    )
    resolvePreflight('ready')
    await flush()
    eq([n(chkFn), u!.check.launchPending, st()], [1, false, { state: 'not-available' }])
    vi.spyOn(ReleaseFeedPin.prototype, 'pinDefault').mockResolvedValueOnce('ready')
    eq(u!.checks.runInBackground(), true)
    await flush()
    eq([n(chkFn), u!.check.launchPending], [2, false])
  }
  // A direct non-checking status during preflight (e.g. reveal) also clears launchPending cleanly.
  let resolvePreflight!: (v: 'ready' | 'not-available') => void
  make(never)
  chkFn.mockImplementation(async () => {
    bus.emit('checking-for-update')
    bus.emit('update-not-available', { version: '1.5.0' })
  })
  metered.mockImplementationOnce(() => new Promise<boolean>(() => {}))
  offer()
  vi.spyOn(ReleaseFeedPin.prototype, 'pinDefault').mockImplementationOnce(
    () => new Promise<'ready' | 'not-available'>((r) => (resolvePreflight = r))
  )
  eq([u!.checks.runInBackground('nudge-reveal'), u!.check.launchPending], [true, true])
  rev()
  eq([u!.check.launchPending, st()], [false, { ...avail(), activeNudgeId: 'nudge-reveal' }])
  resolvePreflight('ready')
  await flush()
  eq(n(chkFn), 0)
  vi.spyOn(ReleaseFeedPin.prototype, 'pinDefault').mockResolvedValueOnce('ready')
  eq(u!.checks.runInBackground(), true)
  await flush()
  eq([n(chkFn), u!.check.launchPending], [1, false])
})
it('transfers an in-flight metered probe to a same-version background reoffer', async () => {
  // Metered: reveals the reoffered update and records one deferral without re-probing.
  let resolveProbe!: (v: boolean) => void
  make(never)
  metered.mockImplementationOnce(() => new Promise<boolean>((r) => (resolveProbe = r)))
  offer('1.6.0')
  eq([n(metered), st()], [1, autoAvail('1.6.0')])
  u!.available.clear()
  pub({ state: 'checking' })
  offer('1.6.0')
  eq([n(metered), st()], [1, autoAvail('1.6.0')])
  resolveProbe(true)
  await flush()
  eq(
    [n(metered), n(dl), st(), outcomes],
    [1, 0, avail('1.6.0'), [bgOut('deferred', 'metered_network')]]
  )
  // Unmetered: starts the automatic download for the reoffered version without re-probing.
  make(never)
  metered.mockImplementationOnce(() => new Promise<boolean>((r) => (resolveProbe = r)))
  offer('1.6.0')
  u!.available.clear()
  pub({ state: 'checking' })
  offer('1.6.0')
  eq([n(metered), st()], [1, autoAvail('1.6.0')])
  resolveProbe(false)
  await flush()
  eq([n(metered), n(dl), outcomes.length], [1, 1, 0])
  match(st(), { state: 'downloading', version: '1.6.0', automaticDownload: true })
})
it('clears a refused build on dismissal but keeps a downloaded update whose install failed', async () => {
  make(ok)
  u!.feed.usePinnedBuild('release')
  u!.check.claimForUser()
  const attemptId = u!.check.begin()
  await u!.check.launch(attemptId)
  bus.emit('checking-for-update')
  bus.emit('update-available', { version: '1.4.0', vendor: { daemonProtocolVersion: 1 } })
  match(st(), { state: 'error', messageCode: 'daemonProtocolDowngrade', retryable: false })
  eq(u!.feed.isRoutine, true)
  u!.status.dismissError()
  eq(st(), { state: 'idle' })

  u!.status.send(done)
  u!.requiredRestart.sendInstallFailure({
    state: 'error',
    message: 'Could not prepare the session for restart.',
    version: '1.6.0',
    retryAction: 'install'
  })
  u!.status.dismissError()
  match(st(), { state: 'error', version: '1.6.0', retryAction: 'install' })
})
