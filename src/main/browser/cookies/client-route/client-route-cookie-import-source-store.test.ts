import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const failure = vi.hoisted(() => ({ enabled: false }))

vi.mock('electron', () => ({
  app: { getPath: () => userDataDir }
}))

vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual<typeof NodeFsPromises>('node:fs/promises')
  return {
    ...actual,
    open: vi.fn(async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args)
      if (!failure.enabled || !String(args[0]).endsWith('.tmp')) {
        return handle
      }
      const originalWriteFile = handle.writeFile.bind(handle)
      Object.assign(handle, {
        writeFile: async (payload: string) => {
          await originalWriteFile(payload.slice(0, 3), 'utf8')
          throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
        }
      })
      return handle
    })
  }
})

let userDataDir = ''
let dir = ''

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orca-cookie-source-store-'))
  userDataDir = join(dir, 'user-data')
  failure.enabled = false
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const source = { browserFamily: 'chrome' as const, importedAt: 1 }

it('updates a symlink target atomically while preserving its link and mode', async () => {
  const target = join(dir, 'sources.json')
  const link = join(userDataDir, 'client-route-cookie-import-sources.json')
  writeFileSync(target, '{}')
  chmodSync(target, 0o600)
  mkdirSync(userDataDir)
  symlinkSync(target, link)

  const { recordClientRouteCookieImportSource } =
    await import('./client-route-cookie-import-source-store')
  await recordClientRouteCookieImportSource({ route: 'env-1', profileId: 'profile-1', source })

  expect(lstatSync(link).isSymbolicLink()).toBe(true)
  expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ 'env-1\u0000profile-1': source })
  expect(lstatSync(target).mode & 0o777).toBe(0o600)
  expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([])
})

it('preserves the previous file and removes a partial temp file after ENOSPC', async () => {
  const target = join(dir, 'user-data', 'client-route-cookie-import-sources.json')
  const previous = '{"env-1\\u0000profile-1":{"browserFamily":"chrome","importedAt":1}}'
  mkdirSync(join(dir, 'user-data'))
  writeFileSync(target, previous)
  failure.enabled = true

  const { recordClientRouteCookieImportSource } =
    await import('./client-route-cookie-import-source-store')
  await recordClientRouteCookieImportSource({ route: 'env-2', profileId: 'profile-2', source })

  expect(readFileSync(target, 'utf8')).toBe(previous)
  expect(readdirSync(join(dir, 'user-data')).filter((name) => name.endsWith('.tmp'))).toEqual([])
})
