import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setSecretStore, type SecretStore } from '../../../../shared/secure-storage/secret-store'
import type { CdpCookie } from '../browser-cdp-cookie'
import {
  readSessionCookieSnapshotOutcome,
  readSessionCookieSnapshotState,
  writeSessionCookieSnapshot
} from './browser-session-cookie-snapshot-file'

vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))

function keyedStore(keyPrefix: string, overrides: Partial<SecretStore> = {}): SecretStore {
  return {
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(`${keyPrefix}:${text}`),
    decryptString: (cipher) => {
      const text = cipher.toString()
      if (!text.startsWith(`${keyPrefix}:`)) {
        throw new Error('decrypt failed')
      }
      return text.slice(keyPrefix.length + 1)
    },
    describeProtectionGap: () => null,
    describeSealing: () => ({ kind: 'os-keychain' }),
    mockKeychain: () => false,
    ...overrides
  }
}

function sessionCookie(name: string, value: string): CdpCookie {
  return { name, value, domain: '.example.com', path: '/', session: true }
}

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('session cookie snapshot across keychains', () => {
  it('starts a separate slot only for a working, non-mock OS keychain and keeps prior sealed data', async () => {
    const cases: {
      store: SecretStore
      reason: 'keychain_locked' | 'keychain_unavailable' | null
    }[] = [
      { store: keyedStore('ours'), reason: null },
      // The key may only be missing for now: the file must stay unread for a later launch.
      {
        store: keyedStore('ours', {
          describeSealing: () => ({ kind: 'none', reason: 'basic_text' })
        }),
        reason: 'keychain_unavailable'
      },
      { store: keyedStore('ours', { describeSealing: undefined }), reason: 'keychain_unavailable' },
      { store: keyedStore('ours', { mockKeychain: () => true }), reason: 'keychain_unavailable' },
      {
        store: keyedStore('ours', {
          decryptString: () => {
            throw new Error('keychain refused')
          }
        }),
        reason: 'keychain_locked'
      }
    ]
    for (const { store: secretStore, reason } of cases) {
      const dir = mkdtempSync(join(tmpdir(), 'orca-session-cookie-snapshot-'))
      dirs.push(dir)
      const file = join(dir, 'default.json')
      const theirs = Buffer.from('theirs:[]').toString('base64')
      const original = JSON.stringify({
        format: 'orca-browser-session-cookies-v1',
        cookies: theirs
      })
      writeFileSync(file, original)
      setSecretStore(secretStore)

      const read = await readSessionCookieSnapshotOutcome(file)

      expect(read).toEqual(
        reason
          ? { ok: false, reason }
          : { ok: true, snapshot: { cookies: [], alternates: [theirs] } }
      )
      expect(readFileSync(file, 'utf8')).toBe(original)
    }
  })

  it('preserves and restores both keychains across switches, empty saves, and bounds alternates', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-session-cookie-snapshot-'))
    dirs.push(dir)
    const file = join(dir, 'default.json')

    // Keychain A saves its login.
    setSecretStore(keyedStore('keyA'))
    await writeSessionCookieSnapshot(file, [sessionCookie('SID_A', 'a1')])

    // Keychain B opens the same file, starts its own slot, and saves its login without dropping A.
    setSecretStore(keyedStore('keyB'))
    const readB = await readSessionCookieSnapshotState(file)
    expect(readB?.cookies).toEqual([])
    expect(readB?.alternates).toHaveLength(1)
    await writeSessionCookieSnapshot(file, [sessionCookie('SID_B', 'b1')], readB?.alternates)

    // Keychain A returns, restores its own cookie, and keeps B's sealed blob.
    setSecretStore(keyedStore('keyA'))
    const readA = await readSessionCookieSnapshotState(file)
    expect(readA?.cookies).toEqual([sessionCookie('SID_A', 'a1')])
    expect(readA?.alternates).toHaveLength(1)

    // Keychain A signs out (empty save): B's blob stays on disk and readable as the primary entry.
    await writeSessionCookieSnapshot(file, [], readA?.alternates)
    expect(existsSync(file)).toBe(true)

    setSecretStore(keyedStore('keyB'))
    const readBAgain = await readSessionCookieSnapshotState(file)
    expect(readBAgain).toEqual({ cookies: [sessionCookie('SID_B', 'b1')], alternates: [] })

    // Switching across five distinct keychains keeps alternates bounded at 3.
    for (const key of ['key1', 'key2', 'key3', 'key4', 'key5']) {
      setSecretStore(keyedStore(key))
      const state = await readSessionCookieSnapshotState(file)
      expect(state).not.toBeNull()
      await writeSessionCookieSnapshot(file, [sessionCookie(key, 'v')], state?.alternates)
    }
    const persisted: unknown = JSON.parse(readFileSync(file, 'utf8'))
    const alternates =
      typeof persisted === 'object' && persisted !== null && 'alternates' in persisted
        ? persisted.alternates
        : null
    expect(Array.isArray(alternates) ? alternates : []).toHaveLength(3)

    // Explicit clear with no alternates removes the file completely.
    await writeSessionCookieSnapshot(file, [], [])
    expect(existsSync(file)).toBe(false)
  })
})
