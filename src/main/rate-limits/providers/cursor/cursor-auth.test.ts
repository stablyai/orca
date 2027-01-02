import type * as ChildProcess from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCipheriv, pbkdf2Sync, randomBytes } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { readCursorDesktopProfile } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import type * as Keychain from '../../../macos-keychain/generic-password'
import {
  resetWindowsSecurityLoadForTests,
  setWindowsSecurityForTests
} from '#shared/secure-storage/windows-security-addon'
import { createFakeWindowsSecurity } from '#shared/secure-storage/windows-security-addon.test-fixture'
import { readCursorAuthSession } from './cursor-auth'
import { isCursorKeychainAllowed, rememberCursorKeychainAllowed } from './cursor-keychain-consent'
import { CursorKeychainPrompt } from './cursor-keychain-prompt'
import { clearRejectedCursorTokens } from './cursor-session-token'
import { resetCursorSafeStorageCacheForTests } from './cursor-windows-safe-storage'

/** Fake the Windows DPAPI key read (native addon) so it returns `plaintext` for any blob. */
function fakeWindowsDpapi(plaintext: Buffer): void {
  const fake = createFakeWindowsSecurity()
  fake.dpapiUnprotectData = () => plaintext
  setWindowsSecurityForTests(fake)
}

vi.mock('@orca/process-host', () => ({ runProcess: vi.fn() }))
vi.mock('../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn', () => ({
  readCursorDesktopProfile: vi.fn(async () => ({ status: 'missing' }))
}))
const execFile = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof ChildProcess>()),
  execFile
}))
vi.mock('../../../macos-keychain/generic-password', async (importOriginal) => ({
  ...(await importOriginal<typeof Keychain>()),
  readKeychainPassword: vi.fn(async () => null)
}))

// Payload {"sub":"auth0|user_1"}; no exp, so it never expires.
const jwt = 'e30.eyJzdWIiOiJhdXRoMHx1c2VyXzEifQ.sig'
let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cursor-auth-'))
  resetCursorSafeStorageCacheForTests()
  rememberCursorKeychainAllowed(false)
  clearRejectedCursorTokens()
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  vi.mocked(runProcess).mockReset()
  execFile.mockReset().mockImplementation(() => {
    throw new Error('Unexpected Keychain prompt')
  })
  vi.mocked(readCursorDesktopProfile).mockClear()
})

afterEach(() => {
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
  resetWindowsSecurityLoadForTests()
  vi.restoreAllMocks()
})

// Cursor 3.x encrypts the IDE token at rest: `cursor-safe-storage:v1:` + v10 + AES-256-GCM under the
// DPAPI-wrapped os_crypt key in the profile's Local State.
function safeStorageEncrypt(token: string, key: Buffer): string {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()])
  return `cursor-safe-storage:v1:${Buffer.concat([
    Buffer.from('v10'),
    nonce,
    ciphertext,
    cipher.getAuthTag()
  ]).toString('base64')}`
}

function ideProfile(accessToken: string) {
  vi.mocked(readCursorDesktopProfile).mockResolvedValue({
    status: 'ok',
    profile: {
      accessToken,
      email: 'ide@example.com',
      membershipType: 'ultra',
      subscriptionStatus: 'active',
      teamId: null
    }
  })
}

function writeLocalState(root: string, wrappedKey: Buffer) {
  writeFileSync(
    join(root, 'Local State'),
    JSON.stringify({ os_crypt: { encrypted_key: wrappedKey.toString('base64') } })
  )
}

function desktopSessionOptions() {
  return {
    cliAuthPath: join(dir, 'auth.json'),
    cliConfigPath: join(dir, 'cli-config.json'),
    desktopStateDbPath: join(dir, 'User', 'globalStorage', 'state.vscdb')
  }
}

it('decrypts the Cursor IDE token encrypted at rest via the DPAPI-wrapped os_crypt key (#37785)', async () => {
  const key = randomBytes(32)
  const wrappedKey = Buffer.concat([Buffer.from('DPAPI'), randomBytes(29)])
  writeLocalState(dir, wrappedKey)
  ideProfile(safeStorageEncrypt(jwt, key))
  fakeWindowsDpapi(key)

  expect(await readCursorAuthSession(desktopSessionOptions())).toMatchObject({
    status: 'ok',
    session: { source: 'desktop', token: { raw: jwt } }
  })
})

function safeStorageCbcEncrypt(
  token: string,
  version: 'v10' | 'v11',
  password: string,
  iterations: number
): string {
  const key = pbkdf2Sync(password, 'saltysalt', iterations, 16, 'sha1')
  const cipher = createCipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '))
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()])
  return `cursor-safe-storage:v1:${Buffer.concat([Buffer.from(version), ciphertext]).toString('base64')}`
}

function nextKeychainPrompt() {
  const started = Promise.withResolvers<{
    finish: (error: Error | null, stdout?: string) => void
    kill: () => void
  }>()
  execFile.mockImplementationOnce((_file, _args, _options, finish) => {
    const kill = vi.fn(() => queueMicrotask(() => finish(new Error('killed'))))
    started.resolve({ finish, kill })
    return { kill }
  })
  return started.promise
}

it('asks for the Keychain only on a click until someone allows it once (#66829)', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  ideProfile(safeStorageCbcEncrypt(jwt, 'v10', 'mac-safe-storage-secret', 1003))
  const background = () => readCursorAuthSession(desktopSessionOptions())
  const restart = () => resetCursorSafeStorageCacheForTests()
  expect(await background()).toMatchObject({ failureKind: 'keychain-permission-needed' })
  expect(execFile).not.toHaveBeenCalled()

  const clicked = nextKeychainPrompt()
  const click = readCursorAuthSession({ ...desktopSessionOptions(), asked: true })
  ;(await clicked).finish(null, 'mac-safe-storage-secret\n')
  expect(await click).toMatchObject({ status: 'ok' })
  expect(await isCursorKeychainAllowed()).toBe(true)

  // "Allow" instead of "Always Allow": macOS asks at the next launch, and then no more.
  restart()
  const relaunch = nextKeychainPrompt()
  const poll = background()
  await relaunch
  await vi.advanceTimersByTimeAsync(3_250)
  expect(await poll).toMatchObject({ failureKind: 'keychain-unavailable' })
  restart()
  expect(await background()).toMatchObject({ failureKind: 'keychain-permission-needed' })
  expect(execFile).toHaveBeenCalledTimes(2)
})

it('keeps one Keychain prompt open until it is answered, for polls and clicks (#91381)', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  const unanswered = { status: 'error', failureKind: 'keychain-unavailable' }
  ideProfile(safeStorageCbcEncrypt(jwt, 'v10', 'mac-safe-storage-secret', 1003))
  rememberCursorKeychainAllowed(true)
  const shown = nextKeychainPrompt()
  const poll = readCursorAuthSession(desktopSessionOptions())
  const prompt = await shown
  await vi.advanceTimersByTimeAsync(3_250)
  expect(await poll).toMatchObject(unanswered)
  expect(prompt.kill).not.toHaveBeenCalled()

  const reachedKey = Promise.withResolvers<void>()
  const profile = await readCursorDesktopProfile('')
  vi.mocked(readCursorDesktopProfile).mockImplementationOnce(async () => {
    reachedKey.resolve()
    return profile
  })
  const settled = vi.fn()
  const click = readCursorAuthSession({
    ...desktopSessionOptions(),
    prompt: new CursorKeychainPrompt(new AbortController().signal)
  }).finally(settled)
  await reachedKey.promise
  await vi.advanceTimersByTimeAsync(29_000)
  expect(settled).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1_250)
  expect(await click).toMatchObject(unanswered)
  expect(prompt.kill).not.toHaveBeenCalled()

  prompt.finish(null, 'mac-safe-storage-secret\n')
  expect(
    await readCursorAuthSession({
      ...desktopSessionOptions(),
      prompt: new CursorKeychainPrompt(new AbortController().signal)
    })
  ).toMatchObject({ status: 'ok', session: { source: 'desktop', token: { raw: jwt } } })
  expect(execFile).toHaveBeenCalledTimes(1)
})

it('decrypts cursor-safe-storage:v1: IDE tokens on macOS and Linux (#37785)', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  ideProfile(safeStorageCbcEncrypt(jwt, 'v10', 'mac-safe-storage-secret', 1003))
  rememberCursorKeychainAllowed(true)
  const prompt = nextKeychainPrompt()
  const read = readCursorAuthSession(desktopSessionOptions())
  ;(await prompt).finish(null, 'mac-safe-storage-secret\n')
  expect(await read).toMatchObject({
    status: 'ok',
    session: { source: 'desktop', token: { raw: jwt } }
  })
  // Cached macOS key avoids spawning security again on subsequent polls.
  expect(await readCursorAuthSession(desktopSessionOptions())).toMatchObject({
    status: 'ok',
    session: { source: 'desktop', token: { raw: jwt } }
  })
  expect(execFile).toHaveBeenCalledTimes(1)

  // Linux v10 uses the static peanuts key with zero subprocesses.
  resetCursorSafeStorageCacheForTests()
  vi.mocked(runProcess).mockReset()
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
  ideProfile(safeStorageCbcEncrypt(jwt, 'v10', 'peanuts', 1))
  expect(await readCursorAuthSession(desktopSessionOptions())).toMatchObject({
    status: 'ok',
    session: { source: 'desktop', token: { raw: jwt } }
  })
  expect(vi.mocked(runProcess)).not.toHaveBeenCalled()
})

it('uses the CLI active team, not the default membership team', async () => {
  writeFileSync(join(dir, 'auth.json'), JSON.stringify({ accessToken: jwt }))
  writeFileSync(
    join(dir, 'cli-config.json'),
    JSON.stringify({ authInfo: { authId: 'auth0|user_1', activeTeamId: 42, teamId: 7 } })
  )

  expect(await readCursorAuthSession(desktopSessionOptions())).toMatchObject({
    status: 'ok',
    session: { source: 'cli', teamId: '42' }
  })
})

it('ignores a CLI team that belongs to a different auth id', async () => {
  writeFileSync(join(dir, 'auth.json'), JSON.stringify({ accessToken: jwt }))
  writeFileSync(
    join(dir, 'cli-config.json'),
    JSON.stringify({ authInfo: { authId: 'auth0|user_other', activeTeamId: 42, teamId: 7 } })
  )

  expect(await readCursorAuthSession(desktopSessionOptions())).toMatchObject({
    status: 'ok',
    session: { source: 'cli', teamId: null }
  })
})

it('keeps the IDE cached team on the session used for usage reads', async () => {
  ideProfile(jwt)
  vi.mocked(readCursorDesktopProfile).mockResolvedValue({
    status: 'ok',
    profile: {
      accessToken: jwt,
      email: 'ide@example.com',
      membershipType: 'enterprise',
      subscriptionStatus: 'active',
      teamId: '42'
    }
  })

  expect(await readCursorAuthSession(desktopSessionOptions())).toMatchObject({
    status: 'ok',
    session: { source: 'desktop', teamId: '42' }
  })
})
