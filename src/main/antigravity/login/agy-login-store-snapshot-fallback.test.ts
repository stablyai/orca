import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as NativeFileCredentials from '../credentials/native-file-credentials'

const mocks = vi.hoisted(() => ({
  antigravityUsesFileStoreAsync: vi.fn(),
  resolveAgyCopySlot: vi.fn()
}))

vi.mock('../credentials/native-file-credentials', async (importOriginal) => {
  const actual = await importOriginal<typeof NativeFileCredentials>()
  return {
    ...actual,
    antigravityUsesFileStoreAsync: mocks.antigravityUsesFileStoreAsync
  }
})

vi.mock('./agy-login-copy-slot', () => ({
  resolveAgyCopySlot: mocks.resolveAgyCopySlot
}))

import { ANTIGRAVITY_LOGIN_FILES } from '../credentials/native-credential-slot'
import { readAgyLoginStoreSnapshot } from './agy-login-store-snapshot'

const dirs: string[] = []
afterEach(() => {
  vi.clearAllMocks()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('readAgyLoginStoreSnapshot Linux non-bypassed unified fallback', () => {
  it('reads the unified token file when resolveAgyCopySlot selects unified on a non-bypassed Linux host', async () => {
    const home = mkdtempSync(join(tmpdir(), 'orca-agy-snapshot-'))
    dirs.push(home)
    const dir = join(home, '.gemini', 'antigravity-cli')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, 'antigravity-oauth-token-unified'),
      JSON.stringify({
        access_token: 'access-1',
        refresh_token: 'refresh-1',
        token_type: 'Bearer',
        expiry: '2030-01-01T00:00:00Z'
      }),
      { mode: 0o600 }
    )

    mocks.antigravityUsesFileStoreAsync.mockResolvedValue(false)
    mocks.resolveAgyCopySlot.mockResolvedValue({ slot: 'unified', needsFlag: true })

    const snapshot = await readAgyLoginStoreSnapshot({
      dir,
      files: ANTIGRAVITY_LOGIN_FILES,
      keychain: false,
      home
    })

    expect(mocks.resolveAgyCopySlot).toHaveBeenCalledWith(
      expect.objectContaining({
        userHome: home,
        keyringBypassed: false
      })
    )
    expect(snapshot.readable).toBe(true)
    expect(snapshot.slot).toBe('unified')
    expect(snapshot.grantId).toMatch(/^file:unified:/)
  })
})
