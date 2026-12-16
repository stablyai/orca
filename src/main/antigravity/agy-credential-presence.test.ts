import { lstat, mkdir, mkdtemp, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
      using platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
      const { dataDir, userHome, geminiDir, canonical } = await makeRoot('orca-agy-keyring-')
      using presence = vi
        .spyOn(macOSCredentials, 'readAntigravityMacOSCredentialPresence')
        .mockResolvedValue('locked')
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
      const old = new Date('2026-01-15T10:00:00Z')
      await utimes(token, old, old)
      const { slotDir } = await prepare()
      const marker = join(slotDir, 'cache', 'antigravity-keyring-unavailable')
      await mkdir(join(slotDir, 'cache'), { recursive: true })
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

      // A keychain probe timeout also keeps the unexpired marker, and concurrent resumes coalesce into one probe.
      let releaseTimeout!: (value: 'timeout') => void
      presence.mockReset().mockImplementation(
        () =>
          new Promise<'timeout'>((resolve) => {
            releaseTimeout = resolve
          })
      )
      const secondChat = await prepare('chat-2')
      const secondMarker = join(secondChat.slotDir, 'cache', 'antigravity-keyring-unavailable')
      await stamp(secondMarker)
      const concurrent = Promise.all([prepare(), prepare('chat-2')])
      await vi.waitFor(() => expect(presence).toHaveBeenCalledTimes(1))
      releaseTimeout('timeout')
      await concurrent
      expect(presence).toHaveBeenCalledTimes(1)
      expect((await stat(marker)).mtime.toISOString()).toBe('2026-01-15T11:59:00.000Z')
      expect((await stat(secondMarker)).mtime.toISOString()).toBe('2026-01-15T11:59:00.000Z')

      // A symlinked slot marker is never trusted and is removed on resume.
      presence.mockResolvedValue('locked')
      await rm(marker)
      const fakeTarget = join(slotDir, 'cache', 'real-target')
      await stamp(fakeTarget)
      await symlink(fakeTarget, marker)
      await prepare()
      await expect(lstat(marker)).rejects.toMatchObject({ code: 'ENOENT' })

      // Unlock, expiry, newer token file, or sign-out fall back to normal sync and clear the slot marker.
      await stamp()
      presence.mockResolvedValue('present')
      await prepare()
      await expect(stat(marker)).rejects.toMatchObject({ code: 'ENOENT' })

      presence.mockResolvedValue('locked')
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

      // Linux locked keyrings follow the same keep-until-unlocked rule.
      await writeFile(token, '{"account":"example"}')
      await utimes(token, old, old)
      platform.mockReturnValue('linux')
      using _fileStore = vi
        .spyOn(fileCredentials, 'antigravityUsesFileStoreAsync')
        .mockResolvedValue(false)
      using linuxLocked = vi
        .spyOn(linuxCredentials, 'isAntigravityLinuxKeyringLocked')
        .mockResolvedValue(true)
      await stamp()
      await stripAntigravitySessionSlotDir(slotDir, userHome)
      await prepare()
      expect((await stat(marker)).mtime.toISOString()).toBe('2026-01-15T11:59:00.000Z')

      linuxLocked.mockResolvedValue(false)
      await prepare()
      await expect(stat(marker)).rejects.toMatchObject({ code: 'ENOENT' })
    }
  )

  it('checks for a locked keyring before probing sessions once the fallback expires', async () => {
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
    vi.spyOn(macOSCredentials, 'readAntigravityMacOSCredentialPresence').mockResolvedValue('locked')
    vi.spyOn(fileCredentials, 'antigravityUsesFileStoreAsync').mockResolvedValue(false)
    vi.spyOn(linuxCredentials, 'readAntigravityLinuxCredential').mockRejectedValue(
      new Error('Your Linux keyring is locked')
    )

    expect(await agyCredentialPresence(userHome, { env: {} })).toBe('present')
    vi.setSystemTime(NOW + 60_000)
    expect(await agyCredentialPresence(userHome, { env: {} })).toBe('locked')

    platform.mockReturnValue('linux')
    expect(await agyCredentialPresence(userHome, { env: {} })).toBe('locked')
  })
})
