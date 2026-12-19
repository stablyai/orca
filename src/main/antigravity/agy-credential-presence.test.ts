import { lstat, mkdir, mkdtemp, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { inCredentialFileOrder } from '../credentials/credential-file-io'
import * as profileStoragePaths from '../orca-profiles/profile-storage-paths'
import { AGY_NO_LOGIN_MARKER } from './agy-stranded-login'
import { agyCredentialPresence } from './agy-credential-presence'
import {
  antigravityCanonicalAppDataDir,
  prepareAntigravitySessionStore
} from './antigravity-session-store'
import { stripAntigravitySessionSlotDir } from './antigravity-session-slot-cleanup'
import { credential } from './native-account-test-fixtures'
import * as fileCredentials from './native-file-credentials'
import * as linuxCredentials from './native-linux-credentials'
import * as macOSCredentials from './native-macos-credentials'

const NOW = Date.UTC(2026, 0, 15, 12)
const dirs: string[] = []

async function makeRoot(prefix: string) {
  const root = await mkdtemp(join(tmpdir(), prefix))
  dirs.push(root)
  const [dataDir, userHome] = [join(root, 'orca-data'), join(root, 'home')]
  const geminiDir = join(userHome, '.gemini')
  return {
    dataDir,
    userHome,
    geminiDir,
    canonical: antigravityCanonicalAppDataDir(geminiDir, false)
  }
}

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('antigravity keyring fallback window', () => {
  it.skipIf(process.platform === 'win32')(
    'keeps a chat timeout across restarts only while its file login can cover a locked keyring',
    async () => {
      using _clock = vi.spyOn(Date, 'now').mockReturnValue(NOW)
      using _platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
      const { dataDir, userHome, geminiDir, canonical } = await makeRoot('orca-agy-keyring-')
      const old = new Date('2026-01-15T10:00:00Z')
      using presenceDetail = vi
        .spyOn(macOSCredentials, 'readAntigravityMacOSCredentialPresenceDetail')
        .mockResolvedValue({ presence: 'locked', modifiedAtMs: old.getTime() })
      const prepare = (sessionId = 'chat') =>
        prepareAntigravitySessionStore({
          dataDirectory: dataDir,
          sessionId,
          geminiDir,
          canonicalAppDataDir: canonical,
          isOrcaOwnedHome: false,
          userHome,
          isGoogleLogin: true,
          env: {},
          clearOverrideAuthState: false
        })

      await mkdir(canonical, { recursive: true })
      const token = join(canonical, 'antigravity-oauth-token')
      await writeFile(token, '{"account":"example"}')
      await utimes(token, old, old)
      const { slotDir } = await prepare()
      const marker = join(slotDir, 'cache', 'antigravity-keyring-unavailable')
      const stamp = async (target = marker, time = new Date('2026-01-15T11:59:00Z')) => {
        await mkdir(join(target, '..'), { recursive: true })
        await writeFile(target, '')
        await utimes(target, time, time)
      }

      // Fresh per-chat timeout survives strip + resume while Keychain stays locked, without promoting to shared home.
      await stamp()
      await stripAntigravitySessionSlotDir(slotDir, userHome)
      await prepare()
      expect((await stat(marker)).mtime.toISOString()).toBe('2026-01-15T11:59:00.000Z')
      const shared = join(canonical, 'cache', 'antigravity-keyring-unavailable')
      await expect(stat(shared)).rejects.toMatchObject({ code: 'ENOENT' })

      // A same-second or newer Keychain mdat invalidates chat-1 (11:59:00.500) while keeping chat-2 (11:59:30).
      await stamp(marker, new Date('2026-01-15T11:59:00.500Z'))
      presenceDetail.mockResolvedValue({
        presence: 'locked',
        modifiedAtMs: Date.parse('2026-01-15T11:59:00Z')
      })
      const secondChat = await prepare('chat-2')
      const secondMarker = join(secondChat.slotDir, 'cache', 'antigravity-keyring-unavailable')
      await stamp(secondMarker, new Date('2026-01-15T11:59:30Z'))
      await Promise.all([prepare(), prepare('chat-2')])
      await expect(stat(marker)).rejects.toMatchObject({ code: 'ENOENT' })
      expect((await stat(secondMarker)).mtime.toISOString()).toBe('2026-01-15T11:59:30.000Z')

      // A lock-check timeout preserves the marker when Keychain mdat predates it, but an unreadable mdat clears it.
      presenceDetail.mockResolvedValue({ presence: 'timeout', modifiedAtMs: old.getTime() })
      await stamp()
      await prepare()
      expect((await stat(marker)).mtime.toISOString()).toBe('2026-01-15T11:59:00.000Z')
      presenceDetail.mockResolvedValue({ presence: 'timeout', modifiedAtMs: null })
      await prepare()
      await expect(stat(marker)).rejects.toMatchObject({ code: 'ENOENT' })

      // Switching slots (legacy -> unified, or unified -> legacy via AGY_UNIFIED_LOGIN=0) clears the stale marker.
      presenceDetail.mockResolvedValue({ presence: 'locked', modifiedAtMs: old.getTime() })
      const unifiedToken = join(canonical, 'antigravity-oauth-token-unified')
      await writeFile(unifiedToken, '{"account":"old-unified","unified":true}')
      await utimes(unifiedToken, old, old)
      const unifiedFlag = join(geminiDir, 'antigravity-unified-session')
      await stamp()
      await stamp(unifiedFlag, new Date('2026-01-15T11:59:30Z'))
      await prepare()
      await expect(stat(marker)).rejects.toMatchObject({ code: 'ENOENT' })
      await stamp()
      await utimes(unifiedFlag, old, old)
      await prepareAntigravitySessionStore({
        dataDirectory: dataDir,
        sessionId: 'chat',
        geminiDir,
        canonicalAppDataDir: canonical,
        isOrcaOwnedHome: false,
        userHome,
        isGoogleLogin: true,
        env: { AGY_UNIFIED_LOGIN: '0' },
        clearOverrideAuthState: false
      })
      await expect(stat(marker)).rejects.toMatchObject({ code: 'ENOENT' })
      await rm(unifiedFlag)
      await rm(unifiedToken)

      // A symlinked slot marker is never trusted and is removed on resume.
      await stamp()
      await rm(marker)
      const fakeTarget = join(slotDir, 'cache', 'real-target')
      await stamp(fakeTarget)
      await symlink(fakeTarget, marker)
      await prepare()
      await expect(lstat(marker)).rejects.toMatchObject({ code: 'ENOENT' })

      // Unlock, expiry, newer token file, or sign-out fall back to normal sync and clear the slot marker.
      await stamp()
      presenceDetail.mockResolvedValue({ presence: 'present', modifiedAtMs: old.getTime() })
      await prepare()
      await expect(stat(marker)).rejects.toMatchObject({ code: 'ENOENT' })

      presenceDetail.mockResolvedValue({ presence: 'locked', modifiedAtMs: old.getTime() })
      await stamp(marker, old)
      await prepare()
      await expect(stat(marker)).rejects.toMatchObject({ code: 'ENOENT' })

      await stamp()
      const changed = new Date('2026-01-15T11:59:30Z')
      await utimes(token, changed, changed)
      await prepare()
      await expect(stat(marker)).rejects.toMatchObject({ code: 'ENOENT' })

      await stamp()
      await rm(token)
      await prepare()
      await expect(stat(marker)).rejects.toMatchObject({ code: 'ENOENT' })

      // A future-dated canonical marker is never copied into a slot.
      await writeFile(token, '{"account":"example"}')
      await utimes(token, old, old)
      await stamp(shared, new Date(NOW + 2 * 60 * 60_000))
      await prepare()
      await expect(stat(marker)).rejects.toMatchObject({ code: 'ENOENT' })
      await rm(shared)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'checks for a locked keyring once the fallback expires, is future-dated, or is a symlink',
    async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(NOW)
      const { userHome, canonical } = await makeRoot('orca-agy-presence-')
      await mkdir(join(canonical, 'cache'), { recursive: true })
      await writeFile(join(canonical, 'antigravity-oauth-token'), credential('file-login'), {
        mode: 0o600
      })
      const marker = join(canonical, 'cache', 'antigravity-keyring-unavailable')
      await writeFile(marker, '')
      const at = new Date(NOW - 59 * 60_000)
      await utimes(marker, at, at)

      const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
      vi.spyOn(macOSCredentials, 'readAntigravityMacOSCredentialPresence').mockResolvedValue(
        'locked'
      )
      vi.spyOn(fileCredentials, 'antigravityUsesFileStoreAsync').mockResolvedValue(false)
      vi.spyOn(linuxCredentials, 'readAntigravityLinuxCredential').mockRejectedValue(
        new Error('Your Linux keyring is locked')
      )

      expect(await agyCredentialPresence(userHome, { env: {} })).toBe('present')
      vi.setSystemTime(NOW + 60_000)
      expect(await agyCredentialPresence(userHome, { env: {} })).toBe('locked')

      platform.mockReturnValue('linux')
      expect(await agyCredentialPresence(userHome, { env: {} })).toBe('locked')

      // Future-dated marker must not stay active indefinitely.
      platform.mockReturnValue('darwin')
      const future = new Date(NOW + 2 * 60 * 60_000)
      await utimes(marker, future, future)
      expect(await agyCredentialPresence(userHome, { env: {} })).toBe('locked')

      // Symlinked canonical marker must not be trusted.
      await rm(marker)
      const target = join(canonical, 'cache', 'symlink-target')
      await writeFile(target, '')
      await utimes(target, new Date(NOW + 60_000), new Date(NOW + 60_000))
      await symlink(target, marker)
      expect(await agyCredentialPresence(userHome, { env: {} })).toBe('locked')
    }
  )
})

describe('antigravity usage check stranded-login retirement', () => {
  it('skips retirement on delayed macOS presence but retires markers on fast usage checks', async () => {
    const { dataDir, userHome, canonical } = await makeRoot('orca-agy-usage-retire-')
    const slotDir = join(dataDir, 'agy-sessions', 'a'.repeat(32))
    const shared = join(canonical, 'antigravity-oauth-token')
    const marker = join(slotDir, AGY_NO_LOGIN_MARKER)
    await mkdir(canonical, { recursive: true })
    await mkdir(slotDir, { recursive: true })
    await writeFile(join(slotDir, 'antigravity-oauth-token'), credential('legacy-login'), {
      mode: 0o600
    })
    await writeFile(marker, '', { mode: 0o600 })

    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    vi.spyOn(profileStoragePaths, 'getProfileUserDataPath').mockReturnValue(dataDir)
    vi.spyOn(fileCredentials, 'antigravityUsesFileStoreAsync').mockResolvedValue(false)
    const detailSpy = vi
      .spyOn(macOSCredentials, 'readAntigravityMacOSCredentialPresenceDetail')
      .mockResolvedValueOnce({ presence: 'present', modifiedAtMs: NOW, delayed: true })
      .mockResolvedValueOnce({ presence: 'present', modifiedAtMs: NOW })
    const presenceSpy = vi
      .spyOn(macOSCredentials, 'readAntigravityMacOSCredentialPresence')
      .mockResolvedValue('absent')

    const drain = () => inCredentialFileOrder(`${shared}.stranded`, async () => undefined)

    expect(await agyCredentialPresence(userHome, { env: {}, allowDelayedMacOSUnlock: true })).toBe(
      'present'
    )
    await drain()
    await expect(stat(marker)).resolves.toBeDefined()

    expect(await agyCredentialPresence(userHome, { env: {}, allowDelayedMacOSUnlock: true })).toBe(
      'present'
    )
    await drain()
    await expect(stat(marker)).rejects.toMatchObject({ code: 'ENOENT' })

    expect(detailSpy).toHaveBeenCalledTimes(2)
    expect(await agyCredentialPresence(userHome, { env: {} })).toBe('absent')
    expect(presenceSpy).toHaveBeenCalledTimes(1)
    await expect(stat(shared)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
