import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { agyCredentialPresence } from './agy-credential-presence'
import { antigravityKeyringFallbackMarker } from './native-credential-backend'
import { antigravityUsesFileStoreAsync } from './native-file-credentials'

// The file store is the one agy uses here, so only the token file and the fallback marker count.
vi.mock('./native-file-credentials', () => ({ antigravityUsesFileStoreAsync: vi.fn() }))

let home = ''
const agyDir = () => join(home, '.gemini', 'antigravity-cli')

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'agy-presence-'))
  vi.mocked(antigravityUsesFileStoreAsync).mockReset()
  vi.mocked(antigravityUsesFileStoreAsync).mockImplementation(async () => true)
})
afterEach(() => {
  rmSync(home, { recursive: true, force: true })
  vi.restoreAllMocks()
})

it('reads the login as absent when its files do not exist (ENOENT)', async () => {
  expect(await agyCredentialPresence(home)).toBe('absent')
})

it('reads the login as absent when a parent is not a folder (ENOTDIR)', async () => {
  writeFileSync(join(home, '.gemini'), '')
  expect(await agyCredentialPresence(home)).toBe('absent')
})

// A token file Orca can't stat for another reason (permissions, a failing disk, here a symlink
// loop) may well hold the login.
// Creating a symlink needs extra rights on Windows.
it.skipIf(process.platform === 'win32')("reads a token file it can't stat as can't check, never absent", async () => {
  mkdirSync(agyDir(), { recursive: true })
  const token = join(agyDir(), 'antigravity-oauth-token')
  symlinkSync(token, token)
  expect(await agyCredentialPresence(home)).toBe('locked')
})

// After a keyring timeout agy may use either store: the marker settles neither presence nor
// absence, so only agy's own answer can.
it('cannot settle the active store when the fallback marker exists', async () => {
  mkdirSync(join(agyDir(), 'cache'), { recursive: true })
  writeFileSync(antigravityKeyringFallbackMarker(home), '')
  expect(await agyCredentialPresence(home)).toBe('unsettled')
})

// agy picks its store from the environment chats launch with, which can differ from Orca's own.
it('chooses the store from the launch environment', async () => {
  const launchEnv = { HOME: home, ORCA_TEST_LAUNCH_ENV: '1' }
  await agyCredentialPresence(home, launchEnv)
  expect(antigravityUsesFileStoreAsync).toHaveBeenCalledWith(
    expect.objectContaining({ ORCA_TEST_LAUNCH_ENV: '1' })
  )
})

// Detection and the sign-in check both ask while a chat opens; one read answers both.
it('shares one read between concurrent callers', async () => {
  const launchEnv = { HOME: home }
  const answers = await Promise.all([
    agyCredentialPresence(home, launchEnv),
    agyCredentialPresence(home, launchEnv)
  ])
  expect(answers).toEqual(['absent', 'absent'])
  expect(antigravityUsesFileStoreAsync).toHaveBeenCalledTimes(1)
  // Nothing settled is kept: the next read looks again.
  await agyCredentialPresence(home, launchEnv)
  expect(antigravityUsesFileStoreAsync).toHaveBeenCalledTimes(2)
})
