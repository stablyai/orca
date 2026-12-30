import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Cookie, Session } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as FsPromises from 'node:fs/promises'
import { setSecretStore } from '#shared/secure-storage/secret-store'
import type { CdpCookie } from '../browser-cdp-cookie'
import type * as ClearStore from '../browser-cookie-clear-store'
import type { CookieClearIdentity } from '../storage/cookie-store-contracts'
import type * as Trackers from './browser-session-cookie-tracker'
import { fakeSession, sessionCookie } from './testing/fake-cookie-session.test-fixture'

type OwnershipTestIo = {
  rmFailures: number
  rmHoldForPath: string | null
  rmHold: Promise<void> | null
  cdpReads: number
  cdpReply: unknown
  cdpHold: Promise<void> | null
  onCdpRead: (() => void) | null
  cdpWrite: ((target: unknown, identity: CookieClearIdentity) => Promise<void>) | null
}

const sessions = new Map<string, ReturnType<typeof fakeSession>>()
const io = vi.hoisted((): OwnershipTestIo => ({
  rmFailures: 0,
  rmHoldForPath: null,
  rmHold: null,
  cdpReads: 0,
  cdpReply: undefined,
  cdpHold: null,
  onCdpRead: null,
  cdpWrite: null
}))

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  session: { fromPartition: (partition: string) => sessions.get(partition) }
}))

vi.mock('../../sessions/profiles/browser-session-registry', () => ({
  browserSessionRegistry: { ensureSessionInitialized: vi.fn(), beginCookieClear: vi.fn() }
}))
vi.mock('../../sessions/partition-policies/browser-session-partition-policies', () => ({
  installBrowserSessionPartitionPoliciesSync: () => sessions.get(PART_A)
}))
vi.mock('../../sessions/requests/browser-session-request-gate', () => ({
  holdBrowserSessionRequestGate: () => () => {}
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    rm: async (...args: Parameters<typeof actual.rm>) => {
      const target = String(args[0])
      if (io.rmHold && (!io.rmHoldForPath || target === io.rmHoldForPath)) {
        await io.rmHold
      }
      if (io.rmFailures > 0) {
        io.rmFailures -= 1
        throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
      }
      return actual.rm(...args)
    }
  }
})

vi.mock('../browser-cookie-clear-store', async (importOriginal) => ({
  ...(await importOriginal<typeof ClearStore>()),
  openCookieClearStore: (target: { cookies: { get: () => Promise<Cookie[]> } }) => ({
    readAllCdpCookies: async (): Promise<CdpCookie[]> => {
      io.cdpReads += 1
      io.onCdpRead?.()
      io.onCdpRead = null
      if (io.cdpHold) {
        await io.cdpHold
      }
      if (io.cdpReply !== undefined) {
        const { requireCdpCookies } = await import('../browser-cdp-cookie')
        return requireCdpCookies(io.cdpReply)
      }
      return (await target.cookies.get()).map(
        ({ name, value, domain, path, secure, httpOnly, session }) => ({
          name,
          value,
          domain,
          path,
          secure,
          httpOnly,
          session
        })
      )
    },
    ...(io.cdpWrite
      ? {
          writeCookieIdentity: async (identity: CookieClearIdentity) =>
            io.cdpWrite?.(target, identity)
        }
      : {}),
    dispose: () => {}
  })
}))

const PART_A = 'persist:browser-profile-a'
const PART_B = 'persist:browser-profile-b'
let directory: string
let decryptFails = false
const rejectedSets = new Set<string>()
let lastTrackers: typeof Trackers | null = null

const settle = () => new Promise((resolve) => setImmediate(resolve))
const fileFor = (id: string) => join(directory, 'browser-session-cookies', `${id}.json`)

async function writesDone(): Promise<void> {
  await Promise.all([...(lastTrackers?.sessionCookieTrackers.values() ?? [])].map((t) => t.saving))
}

async function elapse(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  await writesDone()
}

function storedCookies(id: string): CdpCookie[] {
  const persisted = JSON.parse(readFileSync(fileFor(id), 'utf8'))
  return JSON.parse(Buffer.from(persisted.cookies, 'base64').toString('utf8'))
}

async function launchProfiles(
  profileIds: readonly string[] = ['a'],
  options: { unreadable?: boolean; unrestorable?: string[] } = {}
) {
  for (const filePath of lastTrackers?.sessionCookieTrackers.keys() ?? []) {
    lastTrackers?.stopTrackingSessionCookies(filePath)
  }
  vi.resetModules()
  lastTrackers = await import('./browser-session-cookie-tracker')
  const jars = new Map<string, ReturnType<typeof fakeSession>>()
  const targets = new Map<string, Session>()
  const profiles = profileIds.map((id) => {
    const partition = id === 'a' ? PART_A : id === 'b' ? PART_B : `persist:browser-profile-${id}`
    const jar = fakeSession(rejectedSets)
    sessions.set(partition, jar)
    jars.set(id, jar)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fake implements Session members called here.
    targets.set(id, jar as unknown as Session)
    return { id, scope: 'default' as const, partition, label: id, source: null }
  })
  const snapshots = await import('./browser-session-cookie-snapshot-file')
  snapshots.configureBrowserSessionCookieSnapshots(directory)
  const restore = await import('./browser-session-cookie-restore')
  const clear = await import('./browser-session-cookie-clear')
  const retire = await import('./browser-session-cookie-route-restore')
  const google = await import('../browser-google-cookie-clear')
  decryptFails = options.unreadable ?? false
  for (const name of options.unrestorable ?? []) {
    rejectedSets.add(name)
  }
  try {
    await restore.restoreBrowserSessionCookies(profiles)
  } finally {
    decryptFails = false
    rejectedSets.clear()
  }
  return { jars, targets, restore, clear, retire, snapshots, google }
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-cookie-ownership-quit-'))
  decryptFails = false
  Object.assign(io, {
    rmFailures: 0,
    rmHoldForPath: null,
    rmHold: null,
    cdpReads: 0,
    cdpReply: undefined,
    cdpHold: null,
    onCdpRead: null,
    cdpWrite: null
  })
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(text, 'utf8'),
    decryptString: (cipher) => {
      if (decryptFails) {
        throw new Error('keychain refused')
      }
      return cipher.toString('utf8')
    },
    describeProtectionGap: () => null
  })
})

afterEach(() => {
  for (const filePath of lastTrackers?.sessionCookieTrackers.keys() ?? []) {
    lastTrackers?.stopTrackingSessionCookies(filePath)
  }
  vi.useRealTimers()
  rmSync(directory, { recursive: true, force: true })
})

describe('clear ownership, revocation and receipts', () => {
  it('keeps Google signed out through a retry of unrelated missing session cookies', async () => {
    const { jars, snapshots, google } = await launchProfiles()
    const { BrowserSessionLazyInitializer } =
      await import('../../sessions/profiles/browser-session-lazy-init')
    const { BrowserSessionProfileMap } =
      await import('../../sessions/profiles/browser-session-profile-map')
    const { browserSessionRegistry } =
      await import('../../sessions/profiles/browser-session-registry')
    const profiles = new BrowserSessionProfileMap()
    profiles.set('a', { id: 'a', partition: PART_A, scope: 'default', label: 'a', source: null })
    const lazy = new BrowserSessionLazyInitializer(profiles)
    lazy.deferIfUnmaterialized(PART_A)
    vi.mocked(browserSessionRegistry.ensureSessionInitialized).mockImplementationOnce(
      lazy.ensureInitialized.bind(lazy)
    )
    vi.mocked(browserSessionRegistry.beginCookieClear).mockImplementationOnce(
      lazy.beginCookieClear.bind(lazy)
    )
    await snapshots.writeSessionCookieSnapshot(fileFor('a'), [
      sessionCookie('SID', 'google.com'),
      sessionCookie('HSID', 'google.com'),
      sessionCookie('other', 'example.com')
    ])
    const jar = jars.get('a')!
    rejectedSets.add('HSID')
    rejectedSets.add('other')
    const release = jar.holdFlush()
    const flushing = jar.flushEntered()
    const clearing = google.clearGoogleCookiesFromPartition(PART_A)
    try {
      await Promise.race([flushing, clearing])
      rejectedSets.clear()
      await expect(lazy.ensureInitialized(PART_A)).rejects.toThrow(
        'browser_session_cookie_clear_in_progress'
      )
      expect(jar.names()).toEqual([])
    } finally {
      rejectedSets.clear()
      release()
    }
    expect(await clearing).toBe('cleared')
    expect(storedCookies('a').map((row) => row.name)).toEqual(['other'])
    await lazy.ensureInitialized(PART_A)
    expect(jar.names()).toEqual(['other'])
  })

  it('Google clear revoked during held empty census reports unverified and leaves snapshot intact', async () => {
    const setup = await launchProfiles(['a'])
    await setup.snapshots.writeSessionCookieSnapshot(fileFor('a'), [
      sessionCookie('sid', 'example.com'),
      sessionCookie('SID', 'google.com')
    ])
    const { jars, google } = await launchProfiles(['a'])
    const jar = jars.get('a')!
    // Remove Google live cookie so census finds empty, while snapshot still holds SID.
    await jar.cookies.remove('https://google.com/', 'SID')
    await settle()
    const before = readFileSync(fileFor('a'))

    let authorized = true
    const releaseReads = jar.holdReads()
    const clearing = google.clearGoogleCookiesFromPartition(PART_A, () => {
      if (!authorized) {
        throw new Error('revoked')
      }
    })
    await settle()
    authorized = false
    releaseReads()

    expect(await clearing).toBe('unverified')
    expect(readFileSync(fileFor('a'))).toEqual(before)
  })

  it('post-retirement clear does not reuse a stale unlink receipt when the file is back on disk', async () => {
    const setup = await launchProfiles(['a'])
    await setup.snapshots.writeSessionCookieSnapshot(fileFor('a'), [
      sessionCookie('SID', 'google.com')
    ])
    const { retire, snapshots, google } = await launchProfiles(['a'])
    retire.forgetBrowserSessionCookies('a')
    while (existsSync(fileFor('a'))) {
      await settle()
    }
    // Snapshot recreated on disk without a second retirement.
    await snapshots.writeSessionCookieSnapshot(fileFor('a'), [sessionCookie('SID', 'google.com')])

    expect(await google.clearGoogleCookiesFromPartition(PART_A)).toBe('unverified')
  })
})

describe('per-jar quit reservation and cutoff', () => {
  it('a held unlink on jar A does not block jar B quit save or let post-cutoff work precede jar B quit', async () => {
    const setup = await launchProfiles(['a', 'b'])
    await setup.snapshots.writeSessionCookieSnapshot(fileFor('a'), [
      sessionCookie('sid-a', 'a.example')
    ])
    await setup.snapshots.writeSessionCookieSnapshot(fileFor('b'), [
      sessionCookie('sid-b', 'b.example'),
      sessionCookie('SID', 'google.com')
    ])
    const { jars, restore, retire, google } = await launchProfiles(['a', 'b'])
    const jarB = jars.get('b')!

    // Rotate sid-b on jar B so jar B has a pending quit save.
    await jarB.cookies.set({
      url: 'https://b.example/',
      name: 'sid-b',
      value: 'rotated-before-quit',
      secure: true
    })
    await settle()

    // Hold retirement unlink of jar A indefinitely.
    let releaseA = () => {}
    io.rmHoldForPath = fileFor('a')
    io.rmHold = new Promise((resolve) => (releaseA = resolve))
    retire.forgetBrowserSessionCookies('a')
    await settle()

    // Start quit: jar B's quit write must run immediately even while jar A's unlink is held.
    const quit = restore.flushBrowserSessionCookiesOnQuit()
    // Give jar B's quit write a few ticks to flush while jar A is STILL held.
    for (let i = 0; i < 10; i++) {
      await settle()
    }
    expect(storedCookies('b').find((c) => c.name === 'sid-b')?.value).toBe('rotated-before-quit')

    // Post-cutoff Google clear on jar B runs AFTER jar B's quit write, preserving both edits.
    const postClear = await google.clearGoogleCookiesFromPartition(PART_B)
    expect(postClear).toBe('cleared')
    expect(storedCookies('b').map((c) => [c.name, c.value])).toEqual([
      ['sid-b', 'rotated-before-quit']
    ])

    io.rmHold = null
    io.rmHoldForPath = null
    releaseA()
    await quit
  })

  it('pre-cutoff clear awaiting restore finishes before quit write on the same jar', async () => {
    const setup = await launchProfiles(['a'])
    await setup.snapshots.writeSessionCookieSnapshot(fileFor('a'), [
      sessionCookie('sid', 'example.com'),
      sessionCookie('SID', 'google.com')
    ])
    for (const filePath of lastTrackers?.sessionCookieTrackers.keys() ?? []) {
      lastTrackers?.stopTrackingSessionCookies(filePath)
    }
    vi.resetModules()
    lastTrackers = await import('./browser-session-cookie-tracker')
    const jar = fakeSession()
    sessions.set(PART_A, jar)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fake implements Session members called here.
    const target = jar as unknown as Session
    const snapshots = await import('./browser-session-cookie-snapshot-file')
    snapshots.configureBrowserSessionCookieSnapshots(directory)
    const restore = await import('./browser-session-cookie-restore')
    const clear = await import('./browser-session-cookie-clear')

    // Hold reads so launch restore stays in flight when clear and quit both arrive.
    const releaseReads = jar.holdReads()
    const restoring = restore.restoreBrowserSessionCookies([
      { id: 'a', scope: 'default', partition: PART_A, label: 'a', source: null }
    ])
    const preCutoffClear = clear.clearBrowserCookieJar(target)
    const quit = restore.flushBrowserSessionCookiesOnQuit()
    releaseReads()
    await Promise.all([restoring, preCutoffClear, quit])

    expect(existsSync(fileFor('a'))).toBe(false)
    expect((await launchProfiles(['a'])).jars.get('a')!.names()).toEqual([])
  })

  it('quit before 30s CDP save does not resurrect a removed or rotated twin in a multi-member scope', async () => {
    const partitioned: CdpCookie = {
      ...sessionCookie('sid', 'example.com'),
      value: 'p1-token',
      partitionKey: { topLevelSite: 'https://a.example', hasCrossSiteAncestor: false }
    }
    const unpartitioned: CdpCookie = {
      ...sessionCookie('sid', 'example.com'),
      value: 'u1-token'
    }
    const setup = await launchProfiles(['a'])
    await setup.snapshots.writeSessionCookieSnapshot(fileFor('a'), [unpartitioned, partitioned])

    // Emulate real Electron jar behavior where CDP writes partitioned twins alongside unpartitioned
    // rows and cookies.get({}) returns both without partition keys.
    const partitionedLive: Cookie[] = []
    const attachPartitionedLive = (jar: ReturnType<typeof fakeSession>) => {
      const origGet = jar.cookies.get
      jar.cookies.get = async (filter) => [
        ...(await origGet(filter)),
        ...partitionedLive
          .filter((cookie) => filter?.session === undefined || cookie.session === filter.session)
          .map((cookie) => ({ ...cookie }))
      ]
    }
    io.cdpWrite = async (_target, identity) => {
      if (identity.partitionKey) {
        partitionedLive.push({
          name: identity.name,
          value: identity.value,
          domain: identity.domain ?? 'example.com',
          hostOnly: !identity.domain?.startsWith('.'),
          path: identity.path ?? '/',
          secure: identity.secure ?? false,
          httpOnly: identity.httpOnly ?? false,
          session: identity.expirationDate === undefined,
          sameSite: identity.sameSite ?? 'unspecified'
        })
      }
    }

    // Case 1: Sign-out (removal) of unpartitioned cookie while partitioned twin stays live.
    const signOutLaunch = await launchProfiles(['a'])
    const signOutJar = signOutLaunch.jars.get('a')!
    attachPartitionedLive(signOutJar)
    expect(partitionedLive.map((c) => c.value)).toEqual(['p1-token'])
    await signOutJar.cookies.remove('https://example.com/', 'sid')
    await settle()
    await signOutLaunch.restore.flushBrowserSessionCookiesOnQuit()
    expect(existsSync(fileFor('a'))).toBe(false)

    // Relaunch must not resurrect the deleted unpartitioned session cookie.
    partitionedLive.length = 0
    const afterSignOut = await launchProfiles(['a'])
    expect(afterSignOut.jars.get('a')!.names()).toEqual([])

    // Case 2: In-place rotation of unpartitioned cookie (u1 -> u2) while partitioned twin stays live.
    await setup.snapshots.writeSessionCookieSnapshot(fileFor('a'), [unpartitioned, partitioned])
    const rotateLaunch = await launchProfiles(['a'])
    const rotateJar = rotateLaunch.jars.get('a')!
    attachPartitionedLive(rotateJar)
    await rotateJar.cookies.set({
      url: 'https://example.com/',
      name: 'sid',
      value: 'u2-rotated',
      secure: true
    })
    await settle()
    await rotateLaunch.restore.flushBrowserSessionCookiesOnQuit()

    // Snapshot keeps only the untouched partitioned twin; rotated u1-token is not resurrected.
    expect(storedCookies('a').map((c) => [c.value, c.partitionKey?.topLevelSite])).toEqual([
      ['p1-token', 'https://a.example']
    ])

    // Case 3: CHIPS twin swap (A: p1->p2, B: p2->p1) within <30s before quit drops both stale rows.
    const partA: CdpCookie = {
      ...sessionCookie('sid', 'example.com'),
      value: 'p1-token',
      partitionKey: { topLevelSite: 'https://a.example', hasCrossSiteAncestor: false }
    }
    const partB: CdpCookie = {
      ...sessionCookie('sid', 'example.com'),
      value: 'p2-token',
      partitionKey: { topLevelSite: 'https://b.example', hasCrossSiteAncestor: false }
    }
    partitionedLive.length = 0
    await setup.snapshots.writeSessionCookieSnapshot(fileFor('a'), [partA, partB])
    const swapLaunch = await launchProfiles(['a'])
    const swapJar = swapLaunch.jars.get('a')!
    attachPartitionedLive(swapJar)
    const liveA = { ...partitionedLive[0] }
    const liveB = { ...partitionedLive[1] }
    // Emulate Chromium's paired (overwrite, inserted) events for A: p1->p2 and B: p2->p1.
    partitionedLive[0] = { ...liveA, value: 'p2-token' }
    swapJar.emitChanged(liveA, 'overwrite', true)
    swapJar.emitChanged(partitionedLive[0], 'inserted', false)
    partitionedLive[1] = { ...liveB, value: 'p1-token' }
    swapJar.emitChanged(liveB, 'overwrite', true)
    swapJar.emitChanged(partitionedLive[1], 'inserted', false)
    await settle()
    await swapLaunch.restore.flushBrowserSessionCookiesOnQuit()
    expect(existsSync(fileFor('a'))).toBe(false)

    // Case 4: No-change overwrite on B plus rotation of A with a new partition C carrying A's old
    // value drops A (overwritten) while preserving B (no-op overwrite left it untouched).
    partitionedLive.length = 0
    await setup.snapshots.writeSessionCookieSnapshot(fileFor('a'), [partA, partB])
    const mixedLaunch = await launchProfiles(['a'])
    const mixedJar = mixedLaunch.jars.get('a')!
    attachPartitionedLive(mixedJar)
    const mixedA = { ...partitionedLive[0] }
    const mixedB = { ...partitionedLive[1] }
    // B receives a no-change overwrite (same value and attributes).
    mixedJar.emitChanged(mixedB, 'overwrite', true)
    mixedJar.emitChanged(mixedB, 'inserted-no-change-overwrite', false)
    // A rotates to p3-token while a third partition C is inserted carrying p1-token.
    partitionedLive[0] = { ...mixedA, value: 'p3-token' }
    mixedJar.emitChanged(mixedA, 'overwrite', true)
    mixedJar.emitChanged(partitionedLive[0], 'inserted', false)
    const partCLive = { ...mixedA, value: 'p1-token' }
    partitionedLive.push(partCLive)
    mixedJar.emitChanged(partCLive, 'inserted', false)
    await settle()
    await mixedLaunch.restore.flushBrowserSessionCookiesOnQuit()

    expect(storedCookies('a').map((c) => [c.value, c.partitionKey?.topLevelSite])).toEqual([
      ['p2-token', 'https://b.example']
    ])
  })
})

describe('held CDP read authorization, unread clear recovery, and retry bounds', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })

  it('an older save cannot put a signed-out cookie back after a successful CDP retry', async () => {
    const setup = await launchProfiles()
    await setup.snapshots.writeSessionCookieSnapshot(fileFor('a'), [
      {
        ...sessionCookie('sid', 'example.com'),
        partitionKey: { topLevelSite: 'https://a.example', hasCrossSiteAncestor: false }
      }
    ])
    const { jars, restore, snapshots } = await launchProfiles()
    const jar = jars.get('a')!
    const writing = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const write = snapshots.writeSessionCookieSnapshot
    const held = vi
      .spyOn(snapshots, 'writeSessionCookieSnapshot')
      .mockImplementationOnce(async (...args) => {
        writing.resolve()
        await resume.promise
        await write(...args)
      })
    try {
      await jar.cookies.set({ url: 'https://example.org/', name: 'other', secure: true })
      await settle()
      await vi.advanceTimersByTimeAsync(30_000)
      await writing.promise
      io.cdpWrite = async (_target, { url, name, value }) => jar.cookies.set({ url, name, value })
      await restore.restoreSnapshotTargets([
        { label: 'a', filePath: fileFor('a'), partition: PART_A }
      ])
      expect(jar.names()).toEqual(['other', 'sid'])
      await jar.cookies.remove('https://example.com/', 'sid')
      await settle()
    } finally {
      resume.resolve()
      await writesDone()
      held.mockRestore()
    }
    await restore.flushBrowserSessionCookiesOnQuit()
    expect(storedCookies('a').map((cookie) => cookie.name)).toEqual(['other'])
  })

  it('a held CDP read during quit does not strip unrestored cookies before write authorization', async () => {
    const setup = await launchProfiles(['a'])
    await setup.snapshots.writeSessionCookieSnapshot(fileFor('a'), [
      sessionCookie('sid', 'example.com'),
      sessionCookie('other', 'example.net')
    ])
    const { jars, restore } = await launchProfiles(['a'], { unrestorable: ['sid'] })
    const jar = jars.get('a')!

    // Trigger a CDP save; hold the CDP read while returning `sid` as live.
    let releaseCdp = () => {}
    let cdpEntered = () => {}
    const entered = new Promise<void>((resolve) => (cdpEntered = resolve))
    io.onCdpRead = cdpEntered
    io.cdpHold = new Promise((resolve) => (releaseCdp = resolve))
    io.cdpReply = {
      cookies: [
        sessionCookie('sid', 'example.com'),
        sessionCookie('other', 'example.net'),
        sessionCookie('new', 'example.org')
      ]
    }
    await jar.cookies.set({ url: 'https://example.com/', name: 'sid', secure: true })
    await jar.cookies.remove('https://example.com/', 'sid')
    await settle()
    await vi.advanceTimersByTimeAsync(30_000)
    await entered

    // Quit starts while the CDP read is held: the unauthorized read must not mutate tracker.unrestored.
    const quit = restore.flushBrowserSessionCookiesOnQuit()
    io.cdpHold = null
    releaseCdp()
    await quit

    expect(
      storedCookies('a')
        .map((c) => c.name)
        .sort()
    ).toEqual(['other', 'sid'])
  })

  it.each([0, 1])(
    'whole clear of unread file (rmFailures=%i): failed first census retries without a later event and saves new cookie',
    async (rmFailures) => {
      const setup = await launchProfiles(['a'])
      await setup.snapshots.writeSessionCookieSnapshot(fileFor('a'), [
        sessionCookie('old', 'example.com')
      ])
      const { jars, targets, clear } = await launchProfiles(['a'], { unreadable: true })
      const jar = jars.get('a')!
      const target = targets.get('a')!

      const releaseFlush = jar.holdFlush()
      const clearing = clear.clearBrowserCookieJar(target)
      await settle()
      await jar.cookies.set({ url: 'https://example.org/', name: 'during', secure: true })
      await settle()
      io.rmFailures = rmFailures
      releaseFlush()
      await (rmFailures > 0 ? expect(clearing).rejects.toThrow('EBUSY') : clearing)

      // First census fails with no later cookie event.
      io.cdpReply = {}
      await elapse(30_000)
      expect(io.cdpReads).toBe(1)

      // Next autonomous retry succeeds with healthy CDP and captures `during`.
      io.cdpReply = undefined
      await elapse(30_000)
      expect(io.cdpReads).toBe(2)

      expect(storedCookies('a').map((c) => c.name)).toEqual(['during'])
      const relaunched = await launchProfiles(['a'])
      expect(relaunched.jars.get('a')!.names()).toEqual(['during'])
    }
  )

  it('a saved isolated-frame cookie neither costs a later sign-in nor survives a full clear', async () => {
    const setup = await launchProfiles()
    const isolated = { ...sessionCookie('sid', 'example.com'), partitionKeyOpaque: false }
    await setup.snapshots.writeSessionCookieSnapshot(fileFor('a'), [isolated])
    const { jars } = await launchProfiles()
    await jars.get('a')!.cookies.set({
      url: 'https://example.com/',
      name: 'sid',
      value: 'login',
      secure: true
    })
    await settle()
    await elapse(30_000)
    const relaunched = await launchProfiles()
    expect((await relaunched.jars.get('a')!.cookies.get()).map(({ value }) => value)).toEqual([
      'login'
    ])

    await setup.snapshots.writeSessionCookieSnapshot(fileFor('a'), [isolated])
    const { clear, targets } = await launchProfiles()
    await clear.clearBrowserCookieJar(targets.get('a')!)
    expect(existsSync(fileFor('a'))).toBe(false)
  })
})
