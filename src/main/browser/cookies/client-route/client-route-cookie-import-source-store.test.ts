import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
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

const FILE_NAME = 'client-route-cookie-import-sources.json'
let userDataDir = ''
let dir = ''

beforeEach(() => {
  vi.resetModules()
  dir = mkdtempSync(join(tmpdir(), 'orca-cookie-source-store-'))
  userDataDir = join(dir, 'user-data')
  failure.enabled = false
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

const source = { browserFamily: 'chrome' as const, importedAt: 1 }

it('keeps both imports recorded at the same time', async () => {
  const { recordClientRouteCookieImportSource } =
    await import('./client-route-cookie-import-source-store')
  await Promise.all([
    recordClientRouteCookieImportSource({ route: 'env-1', profileId: 'profile-1', source }),
    recordClientRouteCookieImportSource({ route: 'env-2', profileId: 'profile-2', source })
  ])

  expect(JSON.parse(readFileSync(join(userDataDir, FILE_NAME), 'utf8'))).toEqual({
    'env-1\u0000profile-1': source,
    'env-2\u0000profile-2': source
  })
  expect(readdirSync(userDataDir)).toEqual([FILE_NAME])
})

it('preserves the previous file and removes a partial temp file after ENOSPC', async () => {
  const target = join(userDataDir, FILE_NAME)
  const previous = '{"env-1\\u0000profile-1":{"browserFamily":"chrome","importedAt":1}}'
  mkdirSync(userDataDir)
  writeFileSync(target, previous)
  failure.enabled = true

  const { recordClientRouteCookieImportSource } =
    await import('./client-route-cookie-import-source-store')
  await recordClientRouteCookieImportSource({ route: 'env-2', profileId: 'profile-2', source })

  expect(readFileSync(target, 'utf8')).toBe(previous)
  expect(readdirSync(userDataDir)).toEqual([FILE_NAME])
})
