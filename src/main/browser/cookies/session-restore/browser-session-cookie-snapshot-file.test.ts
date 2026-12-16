import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setSecretStore, type SecretStore } from '../../../../shared/secure-storage/secret-store'
import { restoreSnapshotTargets } from './browser-session-cookie-restore'
import { stopTrackingSessionCookies } from './browser-session-cookie-tracker'
import { clearGoogleCookiesFromPartition } from '../browser-google-cookie-clear'
import { fakeSession } from './testing/fake-cookie-session.test-fixture'
import type { CdpCookie } from '../browser-cdp-cookie'
import {
  readSessionCookieSnapshotOutcome,
  readSessionCookieSnapshotState,
  writeSessionCookieSnapshot
} from './browser-session-cookie-snapshot-file'

const jar = fakeSession()
vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  session: { fromPartition: () => jar }
}))
vi.mock('../../sessions/profiles/browser-session-registry', () => ({ browserSessionRegistry: {} }))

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
    const cases: { store: SecretStore; opensFreshSlot: boolean }[] = [
      { store: keyedStore('ours'), opensFreshSlot: true },
      // The key may only be missing for now: the file must stay unread for a later launch.
      {
        store: keyedStore('ours', {
          describeSealing: () => ({ kind: 'none', reason: 'basic_text' })
        }),
        opensFreshSlot: false
      },
      { store: keyedStore('ours', { describeSealing: undefined }), opensFreshSlot: false },
      { store: keyedStore('ours', { mockKeychain: () => true }), opensFreshSlot: false },
      {
        store: keyedStore('ours', {
          decryptString: () => {
            throw new Error('keychain refused')
          }
        }),
        opensFreshSlot: false
      }
    ]
    for (const { store: secretStore, opensFreshSlot } of cases) {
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

      const read = await readSessionCookieSnapshotState(file)

      expect(read).toEqual(opensFreshSlot ? { cookies: [], alternates: [theirs] } : null)
      expect(readFileSync(file, 'utf8')).toBe(original)
    }
  })

  it('keeps excluded rows bound to their sealed slot through a keychain switch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-session-cookie-snapshot-'))
    dirs.push(dir)
    const file = join(dir, 'default.json')
    const kept = sessionCookie('a', 'kept')
    setSecretStore(keyedStore('A'))
    await writeSessionCookieSnapshot(file, [sessionCookie('b', 'removed'), kept])
    const opened = await readSessionCookieSnapshotOutcome(file)
    if (!opened.ok) {
      throw new Error(opened.reason)
    }
    setSecretStore(
      keyedStore('A', {
        encryptString: () => {
          throw new Error('locked')
        }
      })
    )
    await writeSessionCookieSnapshot(file, [kept], [], opened.source)
    setSecretStore(keyedStore('B'))
    const other = await readSessionCookieSnapshotState(file)
    await writeSessionCookieSnapshot(file, [sessionCookie('b', 'other')], other?.alternates)
    setSecretStore(keyedStore('A'))
    expect((await readSessionCookieSnapshotState(file))?.cookies).toEqual([kept])
  })

  it('keeps a Google sign-out with an unopened slot without dropping its other sites', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-session-cookie-snapshot-'))
    dirs.push(dir)
    const file = join(dir, 'default.json')
    const other = sessionCookie('sid', 'kept')
    setSecretStore(keyedStore('A'))
    await writeSessionCookieSnapshot(file, [
      { ...sessionCookie('SID', 'removed'), domain: '.google.com' },
      other
    ])
    setSecretStore(keyedStore('B'))
    const partition = 'persist:keychain-switch'
    try {
      await restoreSnapshotTargets([{ label: 'default', partition, filePath: file }])
      expect(await clearGoogleCookiesFromPartition(partition, undefined, file)).toBe('empty')
    } finally {
      stopTrackingSessionCookies(file)
    }
    setSecretStore(keyedStore('A'))
    expect((await readSessionCookieSnapshotState(file))?.cookies).toEqual([other])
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
