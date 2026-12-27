import type * as NodeFs from 'node:fs'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { readOrCreateBrowserHostClientId } from './browser-host-client-identity'

const readFailure = vi.hoisted((): { code: string | null } => ({ code: null }))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  return {
    ...actual,
    readFileSync: (...args: Parameters<typeof actual.readFileSync>) => {
      if (readFailure.code && String(args[0]).includes('browser-host-client-identity.json')) {
        throw Object.assign(new Error(readFailure.code), { code: readFailure.code })
      }
      return actual.readFileSync(...args)
    }
  }
})

afterEach(() => {
  readFailure.code = null
})
it('preserves unreadable or newer identity files and replaces corrupt or missing v1', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-host-identity-'))
  try {
    const file = join(dir, 'browser-host-client-identity.json')
    const saved = '{"version":1,"browserHostClientId":"persisted-host-id"}\n'
    writeFileSync(file, saved)
    readFailure.code = 'EBUSY'
    expect(readOrCreateBrowserHostClientId(dir)).toMatch(/^[0-9a-f-]{36}$/)
    readFailure.code = null
    expect(readFileSync(file, 'utf-8')).toBe(saved)
    expect(readOrCreateBrowserHostClientId(dir)).toBe('persisted-host-id')
    const future = '{"version":2,"browserHostClientId":"future-host-id"}\n'
    writeFileSync(file, future)
    expect(readOrCreateBrowserHostClientId(dir)).toMatch(/^[0-9a-f-]{36}$/)
    expect(readFileSync(file, 'utf-8')).toBe(future)
    writeFileSync(file, '{corrupt')
    const repaired = readOrCreateBrowserHostClientId(dir)
    expect(readFileSync(file, 'utf-8')).toBe(`{"version":1,"browserHostClientId":"${repaired}"}\n`)
    const fresh = join(dir, 'fresh')
    expect(readOrCreateBrowserHostClientId(fresh)).toBe(readOrCreateBrowserHostClientId(fresh))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
