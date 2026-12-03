import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as NodeFs from 'node:fs'
import type * as NodeSqlite from 'node:sqlite'

const { sqliteHandles, cleanupOrder, removedPaths } = vi.hoisted(() => {
  const order: string[] = []
  const paths: string[] = []
  return { sqliteHandles: { open: 0 }, cleanupOrder: order, removedPaths: paths }
})

vi.mock('electron', () => ({ app: {}, session: {} }))
vi.mock('../browser-cookie-import-diagnostics', () => ({ diag: vi.fn() }))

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

// Windows refuses to delete a directory while SQLite still holds a file inside it open.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  return {
    ...actual,
    rmSync: (...args: Parameters<typeof actual.rmSync>) => {
      cleanupOrder.push('rmSync')
      removedPaths.push(String(args[0]))
      if (sqliteHandles.open > 0) {
        throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
      }
      actual.rmSync(...args)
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
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

it('closes the SQLite handle before removing the temp copy when moz_cookies is missing', async () => {
  const cookiesPath = join(root, 'cookies.sqlite')
  const source = new sqlite.DatabaseSync(cookiesPath)
  source.exec('CREATE TABLE unrelated (id INTEGER PRIMARY KEY)')
  source.close()

  const result = await importCookiesFromFirefox(
    {
      family: 'firefox',
      label: 'Firefox',
      cookiesPath,
      profiles: [],
      selectedProfile: 'default'
    },
    'persist:test',
    {}
  )

  expect(result).toMatchObject({ ok: false, reasonCode: 'importFailedTryClosing' })
  expect(cleanupOrder).toEqual(['close', 'rmSync'])
  expect(sqliteHandles.open).toBe(0)
  expect(removedPaths.map((path) => fs.existsSync(path))).toEqual([false])
})
