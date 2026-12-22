import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSecretStore, type SecretStore } from '../../../../shared/secure-storage/secret-store'
import type * as Trackers from './browser-session-cookie-tracker'
import { fakeSession, sessionCookie } from './testing/fake-cookie-session.test-fixture'

const PART_DEFAULT = 'persist:browser-profile-default'
const sessions = new Map<string, ReturnType<typeof fakeSession>>()

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  session: { fromPartition: (partition: string) => sessions.get(partition) }
}))

vi.mock('../../sessions/profiles/browser-session-registry', () => ({
  browserSessionRegistry: {
    ensureSessionInitialized: vi.fn(),
    needsSessionInitialization: vi.fn(),
    pendingCookieClear: vi.fn(),
    attachExtensions: vi.fn()
  }
}))

vi.mock('../../sessions/partition-policies/browser-session-partition-policies', () => ({
  installBrowserSessionPartitionPoliciesSync: () => sessions.get(PART_DEFAULT)
}))

vi.mock('../../sessions/requests/browser-session-request-gate', () => ({
  holdBrowserSessionRequestGate: () => () => {}
}))

vi.mock('../../sessions/proxy/browser-session-proxy', () => ({
  applyInitialProxyToSession: () => Promise.resolve(true),
  awaitBrowserSessionProxies: () => Promise.resolve()
}))

vi.mock('../../../network/proxy-settings', () => ({
  isProxySessionApplicationReady: () => true
}))

const OS_KEYCHAIN: SecretStore = {
  isEncryptionAvailable: () => true,
  encryptString: (text) => Buffer.from(`os:${text}`, 'utf8'),
  decryptString: (cipher) => {
    const raw = cipher.toString('utf8')
    if (!raw.startsWith('os:')) {
      throw new Error('wrong key')
    }
    return raw.slice(3)
  },
  describeProtectionGap: () => null,
  describeSealing: () => ({ kind: 'os-keychain' }),
  mockKeychain: () => false
}

const BASIC_TEXT_STORE: SecretStore = {
  isEncryptionAvailable: () => true,
  encryptString: (text) => Buffer.from(`basic:${text}`, 'utf8'),
  decryptString: (cipher) => {
    const raw = cipher.toString('utf8')
    if (!raw.startsWith('basic:')) {
      throw new Error('decrypt failed')
    }
    return raw.slice(6)
  },
  describeProtectionGap: () => 'basic_text',
  describeSealing: () => ({ kind: 'none', reason: 'basic_text' }),
  mockKeychain: () => false
}

const LOCKED_KEYCHAIN: SecretStore = {
  ...OS_KEYCHAIN,
  decryptString: () => {
    throw new Error('keychain refused')
  }
}

let directory: string
let lastTrackers: typeof Trackers | null = null

const snapshotFile = () => join(directory, 'browser-session-cookies', 'default.json')

function stopTrackers(): void {
  for (const filePath of lastTrackers?.sessionCookieTrackers.keys() ?? []) {
    lastTrackers?.stopTrackingSessionCookies(filePath)
  }
}

async function writesDone(): Promise<void> {
  await Promise.all([...(lastTrackers?.sessionCookieTrackers.values() ?? [])].map((t) => t.saving))
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-cookie-unread-keychain-'))
  sessions.clear()
  lastTrackers = null
})

afterEach(() => {
  stopTrackers()
  vi.useRealTimers()
  rmSync(directory, { recursive: true, force: true })
})

describe('offscreen session init with locked or unavailable keyring', () => {
  it.each([
    ['keychain_unavailable', BASIC_TEXT_STORE],
    ['keychain_locked', LOCKED_KEYCHAIN]
  ] as const)(
    'settles unpersisted on %s while preserving sealed snapshot untouched across saves and quit',
    async (_reason, degradedStore) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        // Initial unlocked launch seals a session cookie on disk.
        setSecretStore(OS_KEYCHAIN)
        vi.resetModules()
        const initialSnapshots = await import('./browser-session-cookie-snapshot-file')
        initialSnapshots.configureBrowserSessionCookieSnapshots(directory)
        await initialSnapshots.writeSessionCookieSnapshot(snapshotFile(), [
          sessionCookie('SID', 'example.com')
        ])
        const sealedBefore = readFileSync(snapshotFile(), 'utf8')

        // Relaunch in headless serve mode with a locked or unavailable (basic_text) keyring.
        vi.resetModules()
        lastTrackers = await import('./browser-session-cookie-tracker')
        const jar = fakeSession()
        sessions.set(PART_DEFAULT, jar)
        const snapshots = await import('./browser-session-cookie-snapshot-file')
        snapshots.configureBrowserSessionCookieSnapshots(directory)
        const restore = await import('./browser-session-cookie-restore')
        const saveNow = await import('./browser-session-cookie-save-now')
        const { BrowserSessionLazyInitializer } =
          await import('../../sessions/profiles/browser-session-lazy-init')
        const { BrowserSessionProfileMap } =
          await import('../../sessions/profiles/browser-session-profile-map')
        const { browserSessionRegistry } =
          await import('../../sessions/profiles/browser-session-registry')
        const { prepareOffscreenProfile } =
          await import('../../backends/offscreen-page-window-lifecycle')

        setSecretStore(degradedStore)
        const profile = {
          id: 'default',
          scope: 'default' as const,
          partition: PART_DEFAULT,
          label: 'Default',
          source: null
        }
        const profiles = new BrowserSessionProfileMap()
        profiles.set(profile.id, profile)
        const lazy = new BrowserSessionLazyInitializer(profiles)
        lazy.reset(true)
        lazy.deferIfUnmaterialized(PART_DEFAULT)
        vi.mocked(browserSessionRegistry.needsSessionInitialization).mockImplementation(
          lazy.needsInitialization.bind(lazy)
        )
        vi.mocked(browserSessionRegistry.ensureSessionInitialized).mockImplementation(
          lazy.ensureInitialized.bind(lazy)
        )
        vi.mocked(browserSessionRegistry.pendingCookieClear).mockImplementation(
          lazy.pendingCookieClear.bind(lazy)
        )
        vi.mocked(browserSessionRegistry.attachExtensions).mockResolvedValue(true)

        const created = await prepareOffscreenProfile(
          profile,
          Promise.withResolvers<never>(),
          () => 'created' as const
        )
        expect(created).toBe('created')
        expect(lazy.needsInitialization(PART_DEFAULT)).toBe(false)
        // Cookie imports/copies (cookie-only readiness) still refuse to mutate an unread profile.
        await expect(
          lazy.ensureInitialized(PART_DEFAULT, { waitForCookieRestore: true })
        ).rejects.toThrow(`browser_session_cookie_restore_unread:${_reason}`)

        // Live session cookies stay in memory while saves, durable writes, and quit leave disk untouched.
        await jar.cookies.set({ url: 'https://example.com/', name: 'LIVE_SID', value: 'ephemeral' })
        await vi.advanceTimersByTimeAsync(30_000)
        await writesDone()
        expect(readFileSync(snapshotFile(), 'utf8')).toBe(sealedBefore)
        await expect(
          saveNow.assertSessionCookieRestoreCompleteOrThrow(PART_DEFAULT)
        ).rejects.toThrow('browser_session_cookie_restore_incomplete')
        await expect(saveNow.saveSessionCookiesDurablyOrThrow(PART_DEFAULT)).rejects.toThrow(
          'browser_session_cookie_snapshot_unread'
        )
        await restore.flushBrowserSessionCookiesOnQuit()
        expect(readFileSync(snapshotFile(), 'utf8')).toBe(sealedBefore)

        // A later launch with the OS keychain unlocked restores the untouched snapshot.
        stopTrackers()
        vi.resetModules()
        lastTrackers = await import('./browser-session-cookie-tracker')
        const recoveredJar = fakeSession()
        sessions.set(PART_DEFAULT, recoveredJar)
        setSecretStore(OS_KEYCHAIN)
        const recoveredSnapshots = await import('./browser-session-cookie-snapshot-file')
        recoveredSnapshots.configureBrowserSessionCookieSnapshots(directory)
        const recoveredRestore = await import('./browser-session-cookie-restore')
        await recoveredRestore.restoreBrowserSessionCookies([profile])
        expect(recoveredJar.names()).toEqual(['SID'])
      } finally {
        warn.mockRestore()
      }
    }
  )
})
