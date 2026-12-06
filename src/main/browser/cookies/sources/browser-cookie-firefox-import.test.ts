import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as NodeFs from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import type * as NodeSqlite from 'node:sqlite'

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
    importValidatedCookies: vi.fn(async (cookies: unknown[]) => ({
      ok: true,
      profileId: 'persist:test',
      summary: { importedCookies: cookies.length }
    }))
  }
})

vi.mock('electron', () => ({ app: {}, session: { fromPartition: () => ({}) } }))
vi.mock('../browser-cookie-import-diagnostics', () => ({ diag: vi.fn() }))
vi.mock('../imports/import-validated-cookies', () => ({ importValidatedCookies }))

vi.mock('node:sqlite', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeSqlite>()
  class TrackedDatabaseSync extends actual.DatabaseSync {
    constructor(...args: ConstructorParameters<typeof actual.DatabaseSync>) {
      super(...args)
      sqliteHandles.open += 1
    }

    override close(): void {
      super.close()
      sqliteHandles.open -= 1
      cleanupOrder.push('close')
    }
  }
  return { ...actual, DatabaseSync: TrackedDatabaseSync }
})

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  return {
    ...actual,
    copyFileSync: (...args: Parameters<typeof actual.copyFileSync>) => {
      if (fsFailures.copy) {
        throw busy()
      }
      actual.copyFileSync(...args)
    }
  }
})

// Windows refuses to delete a directory while SQLite still holds a file inside it open.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  return {
    ...actual,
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
