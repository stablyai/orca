import { afterEach, expect, it, vi } from 'vitest'
import type { ChangelogData } from '#shared/updater/update-status-types'
import type { AppUpdateOutcome as O } from '#shared/telemetry/schemas/telemetry-app-event-schemas'
const { dl, bus, F, N, P } = await vi.hoisted(async () => {
  const { EventEmitter: E } = await import('node:events')
  const dl = vi.fn<(t?: { cancelled?: boolean }) => Promise<string[]>>()
  const bus = Object.assign(new E(), { autoInstallOnAppQuit: false, downloadUpdate: dl })
  return { dl, bus, F: () => false, N: () => null, P: () => Promise.resolve() }
})
vi.mock('electron', async () => {
  const { EventEmitter: E } = await import('node:events')
  const app = { isPackaged: true, getVersion: () => '1.5.0', on: vi.fn(), prependListener: vi.fn() }
  return { app, autoUpdater: new E(), powerMonitor: { on: vi.fn() } }
})
vi.mock('../../bun-runtime/bun-aot-runtime-lifecycle', () => ({
  prestageBunAotRuntimeForUpdate: P
}))
vi.mock('../linux-package/linux-update-package-type', () => ({
  isExternallyManagedLinuxInstall: F
}))
vi.mock('../mac-install/shipit-leftover-recovery', () => ({ prepareThisProcessShipItStaging: N }))
vi.mock('../mac-install/updater-mac-install', () => {
  const a = { beginMacUpdateDownload: vi.fn(), isMacInstallerReady: F, isMacInstallRequested: F }
  const b = { abandonDeferredMacInstall: vi.fn(), registerMacUpdaterEvents: vi.fn() }
  return { ...a, ...b, resetMacInstallState: vi.fn() }
})
vi.mock('./electron-updater-proxy-session', () => ({ prepareElectronUpdaterProxySession: vi.fn() }))
vi.mock('../electron-updater-loader', () => ({ loadElectronAutoUpdater: () => bus }))
import { createUpdaterCollaborators } from '../updater-collaborators'
import { registerAutoUpdaterHandlers } from '../updater-events'
import { createUpdaterHandlerContext } from '../updater-handler-context'
import { AUTO_DOWNLOAD_STALL_TIMEOUT_MS as STALL, setUpdaterOutcomeSink } from './updater-state'
type Token = { cancelled?: boolean } | undefined
type DlOut = (t: O['trigger'], r: O['result'], w: O['reason']) => O
const relUrl = 'https://github.com/stablyai/orca/releases/tag/v1.6.0'
const release = { title: 'Orca 1.6.0', description: 'Improvements', releaseNotesUrl: relUrl }
const CHANGELOG: ChangelogData = { release, releasesBehind: 1 }
const avail = (v = '1.6.0') => ({ state: 'available' as const, version: v, changelog: CHANGELOG })
const autoAvail = (v = '1.6.0') => ({ ...avail(v), automaticDownload: true })
const dlOut: DlOut = (trigger, result, reason) => ({ stage: 'download', trigger, result, reason })
const prog = (d: number, t: number, p: number) =>
  bus.emit('download-progress', { delta: d, transferred: t, percent: p })
const adv = (ms: number) => vi.advanceTimersByTime(ms)
const flush = () => Promise.resolve().then(() => {})
const nCalls = (fn: { mock: { calls: unknown[] } }) => fn.mock.calls.length
const ok = (): Promise<string[]> => Promise.resolve([])
const never = () => new Promise<string[]>(() => {})
const eq = (a: unknown, b: unknown) => expect(a).toEqual(b)
const match = (a: unknown, b: object) => expect(a).toMatchObject(b)
const defer = () => {
  let rej!: (e: Error) => void
  return { p: new Promise<string[]>((_, r) => (rej = r)), rej }
}
let active: ReturnType<typeof createUpdaterCollaborators> | null = null
function makeHarness(impl: (t?: Token) => Promise<string[]>) {
  active?.downloads.dispose()
  bus.removeAllListeners()
  bus.autoInstallOnAppQuit = false
  dl.mockReset().mockImplementation(impl)
  const outcomes: O[] = []
  setUpdaterOutcomeSink((o) => outcomes.push(o))
  const u = (active = createUpdaterCollaborators())
  u.settings.connect({ getAutomaticUpdateMode: () => 'auto' })
  u.quitTimeInstall.setSupported(true)
  registerAutoUpdaterHandlers(createUpdaterHandlerContext(u.feed.autoUpdater(), u))
  const offer = (v = '1.6.0') => (
    u.available.offer(v),
    u.downloads.publishOffer(avail(v), { eligible: true, backgroundCheck: true })
  )
  const installSpy = vi.spyOn(u.installs, 'request')
  const errSpy = vi.spyOn(u.status, 'sendError')
  return { u, outcomes, offer, installSpy, errSpy }
}
afterEach(() => {
  active?.downloads.dispose()
  active = null
  bus.removeAllListeners()
  setUpdaterOutcomeSink(null)
  vi.useRealTimers()
  vi.restoreAllMocks()
})
it('keeps background downloads in downloaded state and settles macOS late Squirrel errors', async () => {
  const h1 = makeHarness(ok)
  h1.offer()
  await Promise.resolve()
  h1.u.downloads.publishProgress({ state: 'downloaded', version: '1.6.0' })
  const dlSt = { state: 'downloaded', version: '1.6.0', automaticDownload: true }
  eq([nCalls(h1.installSpy), h1.u.status.current], [0, dlSt])
  expect(h1.outcomes).toContainEqual(dlOut('background', 'succeeded', 'none'))
  const h2 = makeHarness(ok)
  h2.offer()
  await Promise.resolve()
  h2.u.macStaging.start('1.6.0')
  const p100 = { state: 'downloading' as const, percent: 100, version: '1.6.0' }
  h2.u.downloads.publishProgress(p100)
  match(h2.u.status.current, p100)
  h2.u.macStaging.finish()
  bus.emit('error', new Error('Code signature validation failed'))
  eq([nCalls(h2.errSpy), h2.u.status.current], [0, autoAvail()])
  eq(h2.outcomes, [dlOut('background', 'failed', 'download_error')])
})
it('suppresses the normal offer until automatic retries are exhausted and resets on version change or success', async () => {
  let fail = true
  const impl = () => (fail ? Promise.reject(new Error('network reset')) : ok())
  const { u, outcomes, offer, errSpy } = makeHarness(impl)
  offer('1.6.0')
  await flush()
  eq([nCalls(dl), nCalls(errSpy), u.status.current], [1, 0, autoAvail()])
  offer('1.6.0')
  await flush()
  eq([nCalls(dl), nCalls(errSpy), u.status.current], [2, 0, avail()])
  offer('1.6.0')
  await flush()
  const errs = outcomes.filter((o) => o.result === 'failed' && o.reason === 'download_error')
  eq([nCalls(dl), nCalls(errSpy), errs.length, u.status.current], [2, 0, 2, avail()])
  offer('1.7.0')
  await flush()
  eq(u.status.current, autoAvail('1.7.0'))
  u.downloads.revealSuppressedOffer()
  eq(u.status.current, avail('1.7.0'))
  const after17 = nCalls(dl)
  fail = false
  offer('1.6.0')
  await Promise.resolve()
  u.downloads.publishProgress({ state: 'downloaded', version: '1.6.0' })
  eq([after17, nCalls(dl), u.status.current.state], [3, 4, 'downloaded'])
})
it('surfaces manual offers cleanly even after a first failed automatic download', async () => {
  const { u, offer } = makeHarness(() => Promise.reject(new Error('network reset')))
  offer('1.6.0')
  await flush()
  eq(u.status.current, autoAvail())
  u.downloads.publishOffer(avail(), { eligible: true, backgroundCheck: false })
  eq(u.status.current, avail())
})
it('reveals the offer when switching to notify during or after a first failed automatic download', async () => {
  let mode: 'auto' | 'notify' = 'auto'
  const first = defer()
  const h1 = makeHarness(() => first.p)
  h1.u.settings.connect({ getAutomaticUpdateMode: () => mode })
  h1.offer()
  eq(h1.u.status.current.state, 'downloading')
  mode = 'notify'
  h1.u.downloads.revealSuppressedOffer()
  eq(h1.u.status.current.state, 'downloading')
  first.rej(new Error('network reset'))
  await flush()
  eq(h1.u.status.current, avail())

  mode = 'auto'
  const h2 = makeHarness(() => Promise.reject(new Error('network reset')))
  h2.u.settings.connect({ getAutomaticUpdateMode: () => mode })
  h2.offer()
  await flush()
  eq(h2.u.status.current, autoAvail())
  mode = 'notify'
  h2.u.downloads.revealSuppressedOffer()
  eq(h2.u.status.current, avail())
})
it('requires strictly increasing transferred bytes to reset stall timer and isolates late progress', async () => {
  vi.useFakeTimers()
  let token: Token
  const first = defer()
  let calls = 0
  const { u, outcomes, offer } = makeHarness(
    (t) => ((token = t), ++calls === 1 ? first.p : never())
  )
  offer()
  adv(STALL - 60_000)
  prog(1024, 1024, 25)
  adv(STALL - 60_000)
  const mid = u.status.current.state
  prog(0, 1024, 25)
  adv(60_000)
  eq([mid, token?.cancelled, u.status.current], ['downloading', true, autoAvail()])
  expect(outcomes).toContainEqual(dlOut('background', 'failed', 'download_stalled'))
  prog(512, 1536, 40)
  eq(u.status.current, autoAvail())
  first.rej(new Error('cancelled'))
  await flush()
  offer()
  adv(STALL)
  eq(u.status.current, avail())
})
it.each(['after-retry', 'before-retry'] as const)('manual Retry watchdog (%s)', async (order) => {
  vi.useFakeTimers()
  const tokens: Token[] = []
  const first = defer()
  const impl = (t?: Token) => (tokens.push(t), tokens.length === 1 ? first.p : never())
  const { u, outcomes, offer } = makeHarness(impl)
  offer()
  adv(STALL)
  eq([tokens[0]?.cancelled, u.status.current.state], [true, 'available'])
  if (order === 'after-retry') {
    u.downloads.download(false)
    eq([u.status.current.state, nCalls(dl)], ['downloading', 1])
    prog(512, 512, 50)
    match(u.status.current, { state: 'downloading', percent: 0 })
  }
  first.rej(new Error('cancelled'))
  await flush()
  if (order === 'before-retry') {
    u.downloads.download(false)
    expect(vi.getTimerCount()).toBe(1)
  }
  expect(dl).toHaveBeenCalledTimes(2)
  match(u.status.current, { state: 'downloading', percent: 0 })
  adv(STALL)
  eq([tokens[1]?.cancelled, u.status.current.state, vi.getTimerCount()], [true, 'error', 0])
  expect(outcomes).toContainEqual(dlOut('manual', 'failed', 'download_stalled'))
})
it('retains zero waiters across 10 expired retries when a cancelled promise stays pending', async () => {
  vi.useFakeTimers()
  const first = defer()
  const [thenSpy, catchSpy] = [vi.spyOn(first.p, 'then'), vi.spyOn(first.p, 'catch')]
  let calls = 0
  const { u, offer } = makeHarness(() => (++calls === 1 ? first.p : ok()))
  offer()
  adv(STALL)
  eq([nCalls(thenSpy), nCalls(catchSpy), u.status.current.state], [1, 0, 'available'])
  for (let i = 0; i < 10; i += 1) {
    u.downloads.download(false)
    const st = u.status.current.state
    adv(STALL)
    eq([st, u.status.current.state, vi.getTimerCount()], ['downloading', 'error', 0])
  }
  eq([nCalls(dl), nCalls(thenSpy), nCalls(catchSpy)], [1, 1, 0])
  first.rej(new Error('late cancel'))
  await flush()
  const before = nCalls(dl)
  u.downloads.download(false)
  eq([before, nCalls(dl)], [1, 2])
})
it('invalidates active download timers and prevents stale restores after policy withdrawal', async () => {
  vi.useFakeTimers()
  const first = defer()
  let disabled = false
  const policy = { disableUpdates: true, orgIds: ['org-1'] }
  const polErr = { state: 'error', messageCode: 'teamUpdatePolicy' }
  const { u, outcomes, offer } = makeHarness(() => first.p)
  const getTeamUpdatePolicy = () => (disabled ? policy : undefined)
  u.settings.connect({ getAutomaticUpdateMode: () => 'auto', getTeamUpdatePolicy })
  offer()
  eq(u.status.current.state, 'downloading')
  disabled = true
  u.monitors.applyTeamPolicyChange(policy)
  match(u.status.current, polErr)
  adv(STALL + 1000)
  first.rej(new Error('aborted'))
  await flush()
  prog(512, 512, 50)
  match(u.status.current, polErr)
  expect(outcomes).toHaveLength(0)
  disabled = false
  dl.mockResolvedValueOnce([])
  offer('1.7.0')
  match(u.status.current, { state: 'downloading', version: '1.7.0' })
})
it('clears active download and stall watchdog when a Linux manual-install status finishes', async () => {
  vi.useFakeTimers()
  let token: Token
  const { u, outcomes, errSpy } = makeHarness((t) => ((token = t), ok()))
  const hasActive = () => u.downloads.hasActiveDownloadAttempt()
  u.available.offer('1.6.0')
  u.status.send(avail())
  u.downloads.download(false)
  await Promise.resolve()
  eq([hasActive(), vi.getTimerCount()], [true, 1])
  const r1 = { kind: 'linux-package-install', packageType: 'deb' } as const
  const r2 = { reason: 'manual-install-required', version: '1.6.0' } as const
  const m1 = { state: 'error', message: 'Install the downloaded package manually.' } as const
  const manual = { ...m1, messageCode: 'linuxPackageManualInstall', recovery: { ...r1, ...r2 } }
  let during: boolean | undefined
  const sendSpy = vi.spyOn(u.status, 'send').mockImplementationOnce((next, opts) => {
    during = hasActive()
    return Object.getPrototypeOf(u.status).send.call(u.status, next, opts)
  })
  u.downloads.publishProgress(manual)
  eq([sendSpy.mock.calls[0]?.[0], u.status.current], [manual, manual])
  eq([during, hasActive(), token?.cancelled, vi.getTimerCount()], [false, false, false, 0])
  adv(STALL + 60_000)
  eq([u.status.current, nCalls(errSpy), outcomes.length], [manual, 0, 0])
})
