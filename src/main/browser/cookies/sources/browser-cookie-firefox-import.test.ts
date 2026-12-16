import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as NodeFs from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import type * as NodeSqlite from 'node:sqlite'
import type SyncDatabase from '../../../sqlite/sync-database'

const {
  sqliteHandles,
  cleanupOrder,
  removedPaths,
  fsFailures,
  busy,
  ioError,
  importValidatedCookies
} = vi.hoisted(() => {
  const order: string[] = []
  const paths: string[] = []
  return {
    sqliteHandles: { open: 0 },
    cleanupOrder: order,
    removedPaths: paths,
    fsFailures: { copy: false, remove: false },
    busy: (): Error =>
      Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' }),
    // Not a transient Windows lock code, so removeTree fails at once on every platform.
    ioError: (): Error => Object.assign(new Error('EIO: i/o error'), { code: 'EIO' }),
    importValidatedCookies: vi.fn(async (cookies: unknown[], _totalInput?: number) => ({
      ok: true,
      profileId: 'persist:test',
      summary: { importedCookies: cookies.length }
    }))
  }
})

vi.mock('electron', () => ({ app: {}, session: { fromPartition: () => ({}) } }))
vi.mock('../browser-cookie-import-diagnostics', () => ({ diag: vi.fn() }))
vi.mock('../imports/import-validated-cookies', () => ({ importValidatedCookies }))

vi.mock('../../../sqlite/sync-database', async (importOriginal) => {
  const actual = await importOriginal<{ default: typeof SyncDatabase }>()
  class TrackedSyncDatabase extends actual.default {
    constructor(...args: ConstructorParameters<typeof actual.default>) {
      super(...args)
      sqliteHandles.open += 1
    }

    override close(): void {
      super.close()
      sqliteHandles.open -= 1
      cleanupOrder.push('close')
    }
  }
  return { ...actual, default: TrackedSyncDatabase }
})

// Windows refuses to delete a directory while SQLite still holds a file inside it open.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  return {
    ...actual,
    copyFile: async (...args: Parameters<typeof actual.copyFile>) => {
      if (fsFailures.copy) {
        throw busy()
      }
      await actual.copyFile(...args)
    },
    rm: async (...args: Parameters<typeof actual.rm>) => {
      cleanupOrder.push('rm')
      removedPaths.push(String(args[0]))
      if (sqliteHandles.open > 0) {
        throw busy()
      }
      if (fsFailures.remove) {
        throw ioError()
      }
      await actual.rm(...args)
    }
  }
})

const fs = await vi.importActual<typeof NodeFs>('node:fs')
const sqlite = await vi.importActual<typeof NodeSqlite>('node:sqlite')
const { tmpdir } = await import('node:os')
const { join } = await import('node:path')
const { importCookiesFromFirefox } = await import('./browser-cookie-firefox-import')
const { lz4CompressBlock } = await import('../../../daemon/sessions/checkpoint-lz4-block')

let root: string

beforeEach(() => {
  root = fs.mkdtempSync(join(tmpdir(), 'orca-firefox-import-test-'))
  sqliteHandles.open = 0
  cleanupOrder.length = 0
  removedPaths.length = 0
  fsFailures.copy = false
  fsFailures.remove = false
  importValidatedCookies.mockClear()
})

afterEach(() => {
  vi.useRealTimers()
  fs.rmSync(root, { recursive: true, force: true })
  for (const path of removedPaths) {
    fs.rmSync(path, { recursive: true, force: true })
  }
})

function firefoxBrowser(cookiesPath: string) {
  return {
    family: 'firefox' as const,
    label: 'Firefox',
    cookiesPath,
    profiles: [],
    selectedProfile: 'default'
  }
}

function writeFirefoxCookies(cookiesPath: string): void {
  const source = new sqlite.DatabaseSync(cookiesPath)
  source.exec(
    'CREATE TABLE moz_cookies (name TEXT, value TEXT, host TEXT, path TEXT, expiry INTEGER, isSecure INTEGER, isHttpOnly INTEGER, sameSite INTEGER)'
  )
  source.exec("INSERT INTO moz_cookies VALUES ('sid', 'abc', '.example.com', '/', 0, 1, 1, 0)")
  source.close()
}

it('closes the SQLite handle before removing the temp copy when moz_cookies is missing', async () => {
  const cookiesPath = join(root, 'cookies.sqlite')
  const source = new sqlite.DatabaseSync(cookiesPath)
  source.exec('CREATE TABLE unrelated (id INTEGER PRIMARY KEY)')
  source.close()

  const result = await importCookiesFromFirefox(firefoxBrowser(cookiesPath), 'persist:test', {})

  expect(result).toMatchObject({ ok: false, reasonCode: 'importFailedTryClosing' })
  expect(cleanupOrder).toEqual(['close', 'rm'])
  expect(sqliteHandles.open).toBe(0)
  expect(removedPaths.map((path) => fs.existsSync(path))).toEqual([false])
})

it.each(['corrupt', 'unreadable'])(
  'refuses a SQLite-only import with a %s session store',
  async (failure) => {
    const cookiesPath = join(root, 'cookies.sqlite')
    writeFirefoxCookies(cookiesPath)
    const backups = join(root, 'sessionstore-backups')
    fs.mkdirSync(backups)
    const recovery = join(backups, 'recovery.jsonlz4')
    if (failure === 'corrupt') {
      fs.writeFileSync(recovery, 'invalid mozLz4')
    } else {
      fs.mkdirSync(recovery)
    }

    const result = await importCookiesFromFirefox(firefoxBrowser(cookiesPath), 'persist:test', {})

    expect(result).toMatchObject({ ok: false, reasonCode: 'readFailed' })
  }
)

it('returns the imported cookies when snapshot cleanup fails', async () => {
  const cookiesPath = join(root, 'cookies.sqlite')
  writeFirefoxCookies(cookiesPath)
  fsFailures.remove = true

  const result = await importCookiesFromFirefox(firefoxBrowser(cookiesPath), 'persist:test', {})

  expect(result).toMatchObject({ ok: true, profileId: 'persist:test' })
  expect(cleanupOrder).toEqual(['close', 'rm'])
  expect(importValidatedCookies).toHaveBeenCalledOnce()
  expect(importValidatedCookies.mock.calls[0][0]).toMatchObject([
    { name: 'sid', value: 'abc', domain: '.example.com' }
  ])
})

it('reports a copy failure when snapshot cleanup also fails', async () => {
  const cookiesPath = join(root, 'cookies.sqlite')
  writeFirefoxCookies(cookiesPath)
  fsFailures.copy = true
  fsFailures.remove = true

  const result = await importCookiesFromFirefox(firefoxBrowser(cookiesPath), 'persist:test', {})

  expect(result).toMatchObject({ ok: false, reasonCode: 'databaseCopyFailed' })
  expect(cleanupOrder).toEqual(['rm'])
  expect(importValidatedCookies).not.toHaveBeenCalled()
})

it('reports databaseNotFound when cookies.sqlite does not exist in a history-only profile', async () => {
  const result = await importCookiesFromFirefox(
    firefoxBrowser(join(root, 'cookies.sqlite')),
    'persist:test',
    {}
  )

  expect(result).toMatchObject({ ok: false, reasonCode: 'databaseNotFound' })
  expect(importValidatedCookies).not.toHaveBeenCalled()
})

it('reads cookie expiry as milliseconds from a Firefox 142 or later profile', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: 1_800_000_000_000 })
  const cookiesPath = join(root, 'cookies.sqlite')
  const source = new sqlite.DatabaseSync(cookiesPath)
  // Firefox 142 moved to cookie schema 16, which stores expiry in milliseconds.
  source.exec('PRAGMA user_version = 16')
  source.exec(
    'CREATE TABLE moz_cookies (name TEXT, value TEXT, host TEXT, path TEXT, expiry INTEGER, isSecure INTEGER, isHttpOnly INTEGER, sameSite INTEGER)'
  )
  source.exec(
    "INSERT INTO moz_cookies VALUES ('expired', 'abc', '.example.com', '/', 1799913600000, 1, 1, 0), ('live', 'abc', '.example.com', '/', 1800086400000, 1, 1, 0)"
  )
  source.close()

  await importCookiesFromFirefox(firefoxBrowser(cookiesPath), 'persist:test', {})

  expect(importValidatedCookies.mock.calls[0][0]).toMatchObject([
    { name: 'live', expirationDate: 1_800_086_400 }
  ])
})

it('imports only the default context, keeps partitions and adds session-store cookies', async () => {
  const profile = join(root, 'profile')
  fs.mkdirSync(join(profile, 'sessionstore-backups'), { recursive: true })
  const cookiesPath = join(profile, 'cookies.sqlite')
  const source = new sqlite.DatabaseSync(cookiesPath)
  source.exec(
    "CREATE TABLE moz_cookies (originAttributes TEXT NOT NULL DEFAULT '', name TEXT, value TEXT, host TEXT, path TEXT, expiry INTEGER, isSecure INTEGER, isHttpOnly INTEGER, sameSite INTEGER, isPartitionedAttributeSet INTEGER)"
  )
  source.exec(`INSERT INTO moz_cookies VALUES
    ('', 'SID', 'own-login', '.example.com', '/', 0, 1, 1, 1, 0),
    ('^userContextId=2', 'SID', 'work-container', '.example.com', '/', 0, 1, 1, 1, 0),
    ('^partitionKey=%28https%2Cother.test%29', 'SID', 'embedded', '.example.com', '/', 0, 1, 1, 256, 0),
    ('^partitionKey=%28https%2Cexample.com%2Cf%29', 'chips', 'aba', 'example.com', '/', 0, 1, 0, 0, 1),
    ('^partitionKey=%28https%2Cexample.com%29', 'chips', 'first-party', 'example.com', '/', 0, 1, 0, 0, 1),
    ('^partitionKey=%28http%2Cother.test%29', 'insecure', 'x', '.example.com', '/', 0, 0, 0, 0, 0),
    ('^partitionKey=%28moz-extension%2Cabc%29', 'ext', 'x', '.example.com', '/', 0, 1, 0, 0, 0),
    ('^partitionKey=%28https%2C127.0.0.1%2C8443%29', 'ported', 'x', '.example.com', '/', 0, 1, 0, 0, 0),
    ('^firstPartyDomain=other.test', 'SID', 'fpi', '.example.com', '/', 0, 1, 1, 0, 0)`)
  source.close()
  const state = JSON.stringify({
    cookies: [
      {
        host: 'sso.example.com',
        value: 'session-login',
        path: '/',
        name: 'JSESSIONID',
        secure: true,
        httponly: true,
        sameSite: 1,
        originAttributes: {
          userContextId: 0,
          privateBrowsingId: 0,
          firstPartyDomain: '',
          geckoViewSessionContextId: '',
          partitionKey: ''
        }
      },
      {
        host: 'sso.example.com',
        value: 'container',
        name: 'JSESSIONID',
        originAttributes: { userContextId: 3, partitionKey: '' }
      },
      { host: 'sso.example.com', value: 'nameless-token' },
      { host: 'sso.example.com', value: 'elapsed', name: 'old', expiry: 1 },
      { host: 'sso.example.com', value: 'ms-deadline', name: 'live', expiry: 4_102_444_800_000 }
    ]
  })
  const payload = Buffer.from(state, 'utf8')
  const header = Buffer.alloc(12)
  header.write('mozLz40\0', 0, 'latin1')
  header.writeUInt32LE(payload.length, 8)
  fs.writeFileSync(
    join(profile, 'sessionstore-backups', 'recovery.jsonlz4'),
    Buffer.concat([header, lz4CompressBlock(payload)])
  )

  await importCookiesFromFirefox(firefoxBrowser(cookiesPath), 'persist:test', {})

  const [cookies, total] = importValidatedCookies.mock.calls[0]
  expect(total).toBe(14)
  expect(cookies).toMatchObject([
    {
      name: 'JSESSIONID',
      value: 'session-login',
      domain: 'sso.example.com',
      expirationDate: undefined,
      partition: { status: 'unpartitioned' }
    },
    {
      name: '',
      value: 'nameless-token',
      domain: 'sso.example.com',
      expirationDate: undefined,
      partition: { status: 'unpartitioned' }
    },
    {
      name: 'live',
      value: 'ms-deadline',
      domain: 'sso.example.com',
      expirationDate: undefined,
      partition: { status: 'unpartitioned' }
    },
    {
      name: 'SID',
      value: 'own-login',
      domain: '.example.com',
      expirationDate: undefined,
      partition: { status: 'unpartitioned' }
    },
    {
      name: 'SID',
      value: 'embedded',
      domain: '.example.com',
      sameSite: 'no_restriction',
      expirationDate: undefined,
      partition: {
        status: 'partitioned',
        partitionKey: { topLevelSite: 'https://other.test', hasCrossSiteAncestor: true }
      }
    },
    {
      name: 'chips',
      value: 'aba',
      domain: 'example.com',
      expirationDate: undefined,
      partition: {
        status: 'partitioned',
        partitionKey: { topLevelSite: 'https://example.com', hasCrossSiteAncestor: true }
      }
    },
    {
      name: 'chips',
      value: 'first-party',
      domain: 'example.com',
      expirationDate: undefined,
      partition: {
        status: 'partitioned',
        partitionKey: { topLevelSite: 'https://example.com', hasCrossSiteAncestor: false }
      }
    }
  ])
})
