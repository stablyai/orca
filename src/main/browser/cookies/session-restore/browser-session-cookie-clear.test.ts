import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Cookie, Session } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as FsPromises from 'node:fs/promises'
import type * as SecureFile from '#shared/secure-storage/secure-file'
import { setSecretStore } from '#shared/secure-storage/secret-store'
import type { CdpCookie } from '../browser-cdp-cookie'
import type * as ClearStore from '../browser-cookie-clear-store'
import type * as Trackers from './browser-session-cookie-tracker'
import { fakeSession, sessionCookie, type FakeIo } from './testing/fake-cookie-session.test-fixture'

const sessions = new Map<string, ReturnType<typeof fakeSession>>()
const io = vi.hoisted((): FakeIo => ({
  rmCalls: 0,
  rmFailures: 0,
  rmHold: null,
  writes: 0,
  cdpReads: 0,
  // When set, the CDP read replies with this, through the real reply check.
  cdpReply: undefined
}))

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  session: { fromPartition: (partition: string) => sessions.get(partition) }
}))

vi.mock('../../sessions/profiles/browser-session-registry', () => ({ browserSessionRegistry: {} }))

// The snapshot file's removal, which a test can make fail as a busy or locked file does.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return {
    ...actual,
    rm: async (...args: Parameters<typeof actual.rm>) => {
      io.rmCalls += 1
      const hold = io.rmHold
      if (hold) {
        await hold
      }
      if (io.rmFailures > 0) {
        io.rmFailures -= 1
        throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
      }
      return actual.rm(...args)
    }
  }
})

// Counts sealed writes, so a test can show one never landed, not just that a file went later.
vi.mock('#shared/secure-storage/secure-file', async (importOriginal) => {
  const actual = await importOriginal<typeof SecureFile>()
  return {
    ...actual,
    writeSecureFile: (...args: Parameters<typeof actual.writeSecureFile>) => {
      io.writes += 1
      return actual.writeSecureFile(...args)
    }
  }
})

// Stands in for the hidden CDP target: Network.getAllCookies reports what the jar holds.
vi.mock('../browser-cookie-clear-store', async (importOriginal) => ({
  ...(await importOriginal<typeof ClearStore>()),
  openCookieClearStore: (target: { cookies: { get: () => Promise<Cookie[]> } }) => ({
    readAllCdpCookies: async (): Promise<CdpCookie[]> => {
      io.cdpReads += 1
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
    dispose: () => {}
  })
}))

const PARTITION = 'persist:browser-profile-default'
let directory: string
// Set while a launch reads its file: the read fails as it does when the OS keychain refuses.
let decryptFails = false
// Names whose restore into the jar fails while a launch restores, as a rejected cookie does.
const rejectedSets = new Set<string>()
let sealing = true

const snapshotFile = () => join(directory, 'browser-session-cookies', 'default.json')
const settle = () => new Promise((resolve) => setImmediate(resolve))

async function clearGoogle(): Promise<string> {
  const google = await import('../browser-google-cookie-clear')
  return google.clearGoogleCookiesFromPartition(PARTITION)
}

let lastTrackers: typeof Trackers | null = null

/** Waits for the snapshot writes queued now (a fired save's file I/O isn't a timer or microtask). */
async function writesDone(): Promise<void> {
  await Promise.all([...(lastTrackers?.sessionCookieTrackers.values() ?? [])].map((t) => t.saving))
}

async function elapse(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  await writesDone()
}

async function launch(
  options: { clearWhileRestoring?: boolean; unreadable?: boolean; unrestorable?: string[] } = {}
) {
  // The previous launch dies here: its late cookie events and timers must not reach this one.
  for (const filePath of lastTrackers?.sessionCookieTrackers.keys() ?? []) {
    lastTrackers?.stopTrackingSessionCookies(filePath)
  }
  vi.resetModules()
  lastTrackers = await import('./browser-session-cookie-tracker')
  const jar = fakeSession(rejectedSets)
  sessions.set(PARTITION, jar)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fake implements every Session member this code path calls.
  const target = jar as unknown as Session
  const snapshots = await import('./browser-session-cookie-snapshot-file')
  snapshots.configureBrowserSessionCookieSnapshots(directory)
  const restore = await import('./browser-session-cookie-restore')
  const clear = await import('./browser-session-cookie-clear')
  const retire = await import('./browser-session-cookie-route-restore')
  decryptFails = options.unreadable ?? false
  for (const name of options.unrestorable ?? []) {
    rejectedSets.add(name)
  }
  const restored = restore.restoreBrowserSessionCookies([
    { id: 'default', scope: 'default', partition: PARTITION, label: 'Default', source: null }
  ])
  try {
    await Promise.all([
      restored,
      options.clearWhileRestoring && clear.clearBrowserCookieJar(target)
    ])
  } finally {
    decryptFails = false
    rejectedSets.clear()
  }
  return { jar, target, clear, restore, retire, snapshots }
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-session-cookie-restore-'))
  decryptFails = false
  sealing = true
  Object.assign(io, {
    rmCalls: 0,
    rmFailures: 0,
    rmHold: null,
    writes: 0,
    cdpReads: 0,
    cdpReply: undefined
  })
  setSecretStore({
    isEncryptionAvailable: () => sealing,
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

async function saveSnapshot(cookies: CdpCookie[]): Promise<void> {
  const { snapshots } = await launch()
  await snapshots.writeSessionCookieSnapshot(snapshots.snapshotPath('default'), cookies)
}

describe('session cookie snapshot after a cookie clear', () => {
  async function signedIn() {
    const first = await launch()
    await first.snapshots.writeSessionCookieSnapshot(first.snapshots.snapshotPath('default'), [
      sessionCookie('sid', 'example.com'),
      sessionCookie('SID', 'google.com')
    ])
    const second = await launch()
    expect(second.jar.names()).toEqual(['SID', 'sid'])
    return second
  }

  it('a relaunch right after a full clear restores nothing', async () => {
    const { target, clear } = await signedIn()
    await clear.clearBrowserCookieJar(target)

    // Orca dies here, before the 30 s save.
    expect((await launch()).jar.names()).toEqual([])
  })

  it('a clear made while launch is still restoring is not undone by that restore', async () => {
    await signedIn()
    const cleared = await launch({ clearWhileRestoring: true })
    expect(cleared.jar.names()).toEqual([])

    expect((await launch()).jar.names()).toEqual([])
  })

  it('a relaunch right after a partial clear restores only what it kept', async () => {
    const { jar, target, clear } = await signedIn()
    await jar.cookies.remove('https://google.com/', 'SID')
    await clear.clearCookiesDurably(
      target,
      (cookie) => cookie.domain === 'google.com',
      async () => undefined
    )

    expect((await launch()).jar.names()).toEqual(['sid'])
  })
})

describe('session cookie snapshot that a launch could not read', () => {
  async function savedButUnread() {
    await saveSnapshot([sessionCookie('sid', 'example.com'), sessionCookie('SID', 'google.com')])
    const unread = await launch({ unreadable: true })
    expect(unread.jar.names()).toEqual([])
    return { ...unread, before: readFileSync(snapshotFile()) }
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })

  it('a Google-only clear reports it unverified and leaves the file, past the save and quit', async () => {
    const { restore, before } = await savedButUnread()

    // It can't take only Google's cookies out of a file it couldn't read.
    expect(await clearGoogle()).toBe('unverified')
    expect(readFileSync(snapshotFile())).toEqual(before)
    expect(vi.getTimerCount()).toBe(0)
    await elapse(60_000)
    await restore.flushBrowserSessionCookiesOnQuit()

    expect(readFileSync(snapshotFile())).toEqual(before)
    expect(io.cdpReads).toBe(0)
    expect((await launch()).jar.names()).toEqual(['SID', 'sid'])
  })

  it('a full clear whose removal failed is retried by the next save', async () => {
    const { target, clear } = await savedButUnread()
    io.rmFailures = 1
    await expect(clear.clearBrowserCookieJar(target)).rejects.toThrow('EBUSY')
    expect(existsSync(snapshotFile())).toBe(true)

    await elapse(30_000)

    expect(existsSync(snapshotFile())).toBe(false)
    expect((await launch()).jar.names()).toEqual([])
  })
})

describe('session cookie snapshot that a launch read', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })

  it('a clear whose kept cookies cannot be sealed fails and leaves the file', async () => {
    await saveSnapshot([sessionCookie('sid', 'example.com'), sessionCookie('SID', 'google.com')])
    const { restore } = await launch()
    const before = readFileSync(snapshotFile())
    sealing = false

    await expect(clearGoogle()).rejects.toThrow('unsealable')
    expect(readFileSync(snapshotFile())).toEqual(before)
    await elapse(5 * 60_000)
    expect(vi.getTimerCount()).toBe(0)
    expect(io.cdpReads).toBe(0)
    await restore.flushBrowserSessionCookiesOnQuit()

    expect(readFileSync(snapshotFile())).toEqual(before)
    expect(io.rmCalls).toBe(0)
  })

  it('a file that is not JSON is replaced by the next save of live cookies', async () => {
    await saveSnapshot([sessionCookie('sid', 'example.com')])
    writeFileSync(snapshotFile(), '{"format":"orca-browser-session-cook')
    const { jar } = await launch()
    expect(jar.names()).toEqual([])

    await jar.cookies.set({ url: 'https://example.org/', name: 'new', secure: true })
    await settle()
    await elapse(30_000)

    expect(io.cdpReads).toBe(1)
    expect((await launch()).jar.names()).toEqual(['new'])
  })
})

describe('session cookie snapshot of a retired profile', () => {
  async function signedIn() {
    await saveSnapshot([sessionCookie('sid', 'example.com'), sessionCookie('SID', 'google.com')])
    return launch()
  }

  it('a quit save held while the profile is retired does not write the file back', async () => {
    const { jar, restore, retire } = await signedIn()
    await jar.cookies.set({ url: 'https://example.org/', name: 'new', secure: true })
    await settle()
    const release = jar.holdReads()
    const quit = restore.flushBrowserSessionCookiesOnQuit()
    await settle()
    const writes = io.writes
    retire.forgetBrowserSessionCookies('default')
    release()
    await quit

    // Not even for a moment: no write lands after the retirement.
    expect(io.writes).toBe(writes)
    while (existsSync(snapshotFile())) {
      await settle()
    }
  })
})

describe('session cookie clear and quit ordering', () => {
  const isGoogle = (cookie: CdpCookie) => cookie.domain === 'google.com'

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })

  it('quit waits for a clear still flushing the native store', async () => {
    await saveSnapshot([sessionCookie('sid', 'example.com'), sessionCookie('SID', 'google.com')])
    const { jar, target, clear, restore } = await launch()
    await jar.cookies.remove('https://google.com/', 'SID')
    const releaseFlush = jar.holdFlush()
    const clearing = clear.clearCookiesDurably(target, isGoogle, async () => undefined)
    await settle()
    let quitDone = false
    const quit = restore.flushBrowserSessionCookiesOnQuit().then(() => (quitDone = true))
    await settle()
    await settle()

    expect(quitDone).toBe(false)
    releaseFlush()
    expect((await clearing).persisted).toBe(true)
    await quit
    expect((await launch()).jar.names()).toEqual(['sid'])
  })
})

describe('session cookie snapshot with a cookie launch could not restore', () => {
  async function partlyRestored() {
    await saveSnapshot([sessionCookie('sid', 'example.com'), sessionCookie('other', 'example.net')])
    const partial = await launch({ unrestorable: ['sid'] })
    expect(partial.jar.names()).toEqual(['other'])
    // The launch's own CDP merge read doesn't count.
    io.cdpReads = 0
    return partial
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })

  it('a save on quit keeps it', async () => {
    const { jar, restore } = await partlyRestored()

    await jar.cookies.set({ url: 'https://example.org/', name: 'new', secure: true })
    await settle()
    await restore.flushBrowserSessionCookiesOnQuit()

    expect((await launch()).jar.names()).toEqual(['other', 'sid'])
  })

  it('a real sign-out elsewhere and a newer value for it still stick', async () => {
    const { jar } = await partlyRestored()

    await jar.cookies.remove('https://example.net/', 'other')
    await jar.cookies.set({
      url: 'https://example.com/',
      name: 'sid',
      value: 'newer',
      secure: true
    })
    await settle()
    await elapse(30_000)

    const relaunched = await launch()
    expect(relaunched.jar.names()).toEqual(['sid'])
    expect((await relaunched.jar.cookies.get()).map((cookie) => cookie.value)).toEqual(['newer'])
  })
})

describe('a cookie clear, quit and retirement at the real callers', () => {
  const signedIn = async () => {
    await saveSnapshot([sessionCookie('sid', 'example.com'), sessionCookie('SID', 'google.com')])
    return launch()
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })

  it('a Google clear revoked midway persists nothing', async () => {
    await signedIn()
    const before = readFileSync(snapshotFile())
    let checks = 0
    const google = await import('../browser-google-cookie-clear')

    const result = await google.clearGoogleCookiesFromPartition(PARTITION, () => {
      checks += 1
      if (checks > 1) {
        throw new Error('The browser profile connection changed. Try again.')
      }
    })

    expect(result).toBe('unverified')
    expect(readFileSync(snapshotFile())).toEqual(before)
  })

  it('a Google clear queued behind quit edits what quit wrote, so a sign-out sticks', async () => {
    const { jar, restore } = await signedIn()
    await jar.cookies.remove('https://example.com/', 'sid')
    await settle()
    const release = jar.holdReads()
    const quit = restore.flushBrowserSessionCookiesOnQuit()
    await settle()
    const clearing = clearGoogle()
    await settle()
    release()
    await quit
    await clearing

    expect((await launch()).jar.names()).toEqual([])
  })
})
