import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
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
import * as defaultKeychain from './macos-default-keychain-lock'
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

  it.skipIf(process.platform === 'win32')(
    'treats an empty token file as absent on a file-store host',
    async () => {
      const { userHome, canonical } = await makeRoot('orca-agy-empty-presence-')
      await mkdir(canonical, { recursive: true })
      await writeFile(join(canonical, 'antigravity-oauth-token'), '', { mode: 0o600 })

      expect(
        await agyCredentialPresence(userHome, {
          env: { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' },
          trustKeyringFallbackMarker: false,
          requireConfirmedCredentials: true
        })
      ).toBe('absent')
    }
  )

  it.skipIf(process.platform === 'win32')(
    'treats empty Linux fallback legacy and unified token files as absent (#72761)',
    async () => {
      const { userHome, geminiDir, canonical } = await makeRoot('orca-agy-empty-linux-')
      await mkdir(join(canonical, 'cache'), { recursive: true, mode: 0o700 })
      await writeFile(join(canonical, 'antigravity-oauth-token'), '', { mode: 0o600 })
      vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
      vi.spyOn(fileCredentials, 'antigravityUsesFileStoreAsync').mockResolvedValue(false)
      const linuxSpy = vi
        .spyOn(linuxCredentials, 'readAntigravityLinuxCredential')
        .mockResolvedValue(null)
      const opts = { env: {}, trustKeyringFallbackMarker: false, requireConfirmedCredentials: true }
      const missingTool = new linuxCredentials.AntigravityKeyringToolMissingError(
        'secret-tool',
        'missing'
      )

      expect(await agyCredentialPresence(userHome, opts)).toBe('absent')
      linuxSpy.mockRejectedValue(missingTool)
      expect(await agyCredentialPresence(userHome, opts)).toBe('keyring-tool-missing')

      await writeFile(join(canonical, 'antigravity-oauth-token-unified'), '', { mode: 0o600 })
      await writeFile(join(canonical, 'antigravity-oauth-token-unified-session'), '', {
        mode: 0o600
      })
      linuxSpy.mockResolvedValue(null)
      const slots: string[] = []
      expect(await agyCredentialPresence(userHome, { ...opts, onSlot: (s) => slots.push(s) })).toBe(
        'absent'
      )
      expect(slots).toEqual(['legacy'])
      linuxSpy.mockRejectedValue(missingTool)
      expect(await agyCredentialPresence(userHome, opts)).toBe('keyring-tool-missing')

      await writeFile(join(canonical, 'cache', 'antigravity-keyring-unavailable'), '')
      expect(await agyCredentialPresence(userHome, opts)).toBe('absent')
      await writeFile(join(geminiDir, 'antigravity-unified-session'), '', { mode: 0o600 })
      expect(await agyCredentialPresence(userHome, opts)).toBe('absent')
    }
  )

  it.skipIf(process.platform === 'win32')(
    'detects Linux unified token file on null keyring or missing secret-tool, emits one coherent slot, keeps locked keyrings locked, and never mutates stages (#72761)',
    async () => {
      const { userHome, geminiDir, canonical } = await makeRoot('orca-agy-72761-')
      const stageDir = join(canonical, '.orca-credential-switch')
      await mkdir(stageDir, { recursive: true, mode: 0o700 })
      const heldPath = join(stageDir, 'antigravity-oauth-token.deadbeef00000002.held')
      const stagedBody = credential('stage-intact')
      await writeFile(heldPath, stagedBody, { mode: 0o600 })
      const unifiedToken = JSON.stringify({ ...JSON.parse(credential('u72761')), unified: true })
      await writeFile(join(canonical, 'antigravity-oauth-token-unified'), unifiedToken, {
        mode: 0o600
      })
      await writeFile(join(canonical, 'antigravity-oauth-token-unified-session'), '', {
        mode: 0o600
      })

      vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
      const fileStoreSpy = vi
        .spyOn(fileCredentials, 'antigravityUsesFileStoreAsync')
        .mockResolvedValue(false)
      const linuxSpy = vi
        .spyOn(linuxCredentials, 'readAntigravityLinuxCredential')
        .mockResolvedValue(null)

      // 1) D-Bus keyring unavailable (null): finds unified file, emits onSlot ONCE, leaves stage untouched.
      const slotsNull: string[] = []
      expect(
        await agyCredentialPresence(userHome, {
          env: {},
          requireConfirmedCredentials: true,
          onSlot: (s) => slotsNull.push(s)
        })
      ).toBe('present')
      expect(slotsNull).toEqual(['unified'])
      expect(await readFile(heldPath, 'utf8')).toBe(stagedBody)
      await expect(stat(join(geminiDir, 'antigravity-unified-session'))).rejects.toMatchObject({
        code: 'ENOENT'
      })

      // 2) Missing secret-tool with unified file + app marker reports present and emits one slot.
      linuxSpy.mockRejectedValue(
        new linuxCredentials.AntigravityKeyringToolMissingError(
          'secret-tool',
          'secret-tool missing'
        )
      )
      const slotsMissingTool: string[] = []
      expect(
        await agyCredentialPresence(userHome, {
          env: {},
          requireConfirmedCredentials: true,
          onSlot: (s) => slotsMissingTool.push(s)
        })
      ).toBe('present')
      expect(slotsMissingTool).toEqual(['unified'])

      // 3) Locked keyring MUST stay locked even when unified token file + app marker exist.
      linuxSpy.mockRejectedValue(new Error('Your Linux keyring is locked'))
      expect(
        await agyCredentialPresence(userHome, { env: {}, requireConfirmedCredentials: true })
      ).toBe('locked')

      // 4) Forced-file host with live legacy token + stale desktop unified marker reports legacy once.
      fileStoreSpy.mockResolvedValue(true)
      await rm(join(canonical, 'antigravity-oauth-token-unified-session'))
      await writeFile(join(geminiDir, 'antigravity-unified-session'), '', { mode: 0o600 })
      await writeFile(join(canonical, 'antigravity-oauth-token'), credential('legacy-live'), {
        mode: 0o600
      })
      const slotsForced: string[] = []
      expect(
        await agyCredentialPresence(userHome, {
          env: { AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' },
          onSlot: (s) => slotsForced.push(s)
        })
      ).toBe('present')
      expect(slotsForced).toEqual(['legacy'])
      expect(await readFile(heldPath, 'utf8')).toBe(stagedBody)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'reports Linux fallback token stat errors as locked instead of absent, while keeping ENOTDIR absent (#72761)',
    async () => {
      const { userHome, canonical } = await makeRoot('orca-agy-72761-stat-')
      await mkdir(canonical, { recursive: true, mode: 0o700 })
      const legacyPath = join(canonical, 'antigravity-oauth-token')
      const unifiedPath = join(canonical, 'antigravity-oauth-token-unified')
      const appFlagPath = join(canonical, 'antigravity-oauth-token-unified-session')
      const unifiedToken = JSON.stringify({ ...JSON.parse(credential('u-stat')), unified: true })
      await writeFile(unifiedPath, unifiedToken, { mode: 0o600 })
      await writeFile(appFlagPath, '', { mode: 0o600 })

      vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
      vi.spyOn(fileCredentials, 'antigravityUsesFileStoreAsync').mockResolvedValue(false)
      vi.spyOn(linuxCredentials, 'readAntigravityLinuxCredential').mockResolvedValue(null)

      // 1) Active app unified marker + unified token stays authoritative even if a pre-cleanup legacy file exists.
      await writeFile(legacyPath, credential('staged-legacy'), { mode: 0o600 })
      const slotsUnified: string[] = []
      expect(
        await agyCredentialPresence(userHome, {
          env: {},
          requireConfirmedCredentials: true,
          onSlot: (s) => slotsUnified.push(s)
        })
      ).toBe('present')
      expect(slotsUnified).toEqual(['unified'])

      // 2) Unreadable unified fallback token (ELOOP) reports locked instead of falling back to legacy.
      await rm(unifiedPath)
      await symlink(unifiedPath, unifiedPath)
      expect(
        await agyCredentialPresence(userHome, { env: {}, requireConfirmedCredentials: true })
      ).toBe('locked')

      // 3) Without the unified marker, an unreadable legacy token (ELOOP) reports locked instead of absent.
      await rm(appFlagPath)
      await rm(legacyPath)
      await symlink(legacyPath, legacyPath)
      expect(
        await agyCredentialPresence(userHome, { env: {}, requireConfirmedCredentials: true })
      ).toBe('locked')

      // 4) ENOTDIR (non-directory app-data path) still counts as definitive absence.
      await rm(canonical, { recursive: true, force: true })
      await writeFile(canonical, 'not-a-dir', { mode: 0o600 })
      expect(
        await agyCredentialPresence(userHome, { env: {}, requireConfirmedCredentials: true })
      ).toBe('absent')
    }
  )

  it.skipIf(process.platform === 'win32')(
    'checks macOS Keychain and ~/.gemini/antigravity-unified-session when SSH_* env vars are inherited and the keychain is unlocked',
    async () => {
      const { userHome, geminiDir } = await makeRoot('orca-agy-darwin-ssh-')
      await mkdir(geminiDir, { recursive: true, mode: 0o700 })
      await writeFile(join(geminiDir, 'antigravity-unified-session'), '', { mode: 0o600 })

      vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
      vi.spyOn(defaultKeychain, 'isDefaultMacOSKeychainLocked').mockResolvedValue(false)
      vi.spyOn(macOSCredentials, 'readAntigravityMacOSCredentialPresence').mockImplementation(
        async (target) =>
          target?.service === 'gemini' && target?.account === 'antigravity-unified'
            ? 'present'
            : 'absent'
      )

      const observed: [string, boolean][] = []
      const presence = await agyCredentialPresence(userHome, {
        env: {
          SSH_CLIENT: '192.0.2.10 54321 22',
          SSH_CONNECTION: '192.0.2.10 54321 192.0.2.20 22',
          SSH_TTY: '/dev/ttys001'
        },
        onSlot: (slot, keyringBypassed) => observed.push([slot, keyringBypassed])
      })

      expect(presence).toBe('present')
      expect(observed).toEqual([['unified', false]])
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

    const drain = async () => {
      await new Promise((resolve) => setImmediate(resolve))
      await inCredentialFileOrder(`${shared}.stranded`, async () => undefined)
    }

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
