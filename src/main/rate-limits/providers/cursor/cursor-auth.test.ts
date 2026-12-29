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
} from '../../../../shared/secure-storage/windows-security-addon'
import { createFakeWindowsSecurity } from '../../../../shared/secure-storage/windows-security-addon.test-fixture'
import { readCursorAuthSession } from './cursor-auth'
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
      subscriptionStatus: 'active'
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

function mockMacSilentProbe(result: 'allowed' | 'absent' | 'locked' | 'prompt-required' | 'error') {
  vi.mocked(runProcess).mockResolvedValueOnce({
    code: result === 'error' ? 1 : 0,
    signal: null,
    timedOut: false,
    outputTruncated: false,
    stdout: result === 'error' ? '' : `${result}\n`,
    stderr: ''
  })
}

it('decrypts cursor-safe-storage:v1: IDE tokens on macOS and Linux (#37785)', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  ideProfile(safeStorageCbcEncrypt(jwt, 'v10', 'mac-safe-storage-secret', 1003))
  mockMacSilentProbe('allowed')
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

it('skips macOS Cursor Safe Storage reads on background polls when security would prompt (#91387)', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  ideProfile(safeStorageCbcEncrypt(jwt, 'v10', 'mac-safe-storage-secret', 1003))

  const outcomes: readonly ('prompt-required' | 'locked' | 'error')[] = [
    'prompt-required',
    'locked',
    'error'
  ]
  for (const outcome of outcomes) {
    resetCursorSafeStorageCacheForTests()
    vi.mocked(runProcess).mockReset()
    mockMacSilentProbe(outcome)
    expect(await readCursorAuthSession(desktopSessionOptions())).toMatchObject({
      status: 'error',
      failureKind: 'keychain-unavailable'
    })
    // Subsequent background polls reuse the cached result without re-probing or prompting.
    expect(await readCursorAuthSession(desktopSessionOptions())).toMatchObject({
      status: 'error',
      failureKind: 'keychain-unavailable'
    })
    expect(vi.mocked(runProcess)).toHaveBeenCalledTimes(1)
    expect(execFile).not.toHaveBeenCalled()
  }
})

it('keeps an explicit interactive Cursor Safe Storage prompt alive without a kill timer (#91387)', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  ideProfile(safeStorageCbcEncrypt(jwt, 'v10', 'mac-safe-storage-secret', 1003))

  // Background startup poll sees security is not in the ACL and skips without prompting.
  mockMacSilentProbe('prompt-required')
  expect(await readCursorAuthSession(desktopSessionOptions())).toMatchObject({
    status: 'error',
    failureKind: 'keychain-unavailable'
  })
  expect(execFile).not.toHaveBeenCalled()

  // Explicit user refresh opens an interactive prompt that stays alive past 3s and 30s.
  const controller = new AbortController()
  const started = nextKeychainPrompt()
  const interactiveRead = readCursorAuthSession({
    ...desktopSessionOptions(),
    prompt: new CursorKeychainPrompt(controller.signal)
  })
  const child = await started

  await vi.advanceTimersByTimeAsync(60_000)
  expect(child.kill).not.toHaveBeenCalled()

  // Concurrent background polls do not kill or duplicate the open interactive prompt.
  expect(await readCursorAuthSession(desktopSessionOptions())).toMatchObject({
    status: 'error',
    failureKind: 'keychain-unavailable'
  })
  expect(execFile).toHaveBeenCalledTimes(1)
  expect(child.kill).not.toHaveBeenCalled()

  // Completing the prompt persists the key for subsequent background reads.
  child.finish(null, 'mac-safe-storage-secret\n')
  expect(await interactiveRead).toMatchObject({
    status: 'ok',
    session: { source: 'desktop', token: { raw: jwt } }
  })
  expect(await readCursorAuthSession(desktopSessionOptions())).toMatchObject({
    status: 'ok',
    session: { source: 'desktop', token: { raw: jwt } }
  })
  expect(execFile).toHaveBeenCalledTimes(1)
})

it('aborts an interactive Cursor Safe Storage prompt on signal cancellation and honors denial (#91387)', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  ideProfile(safeStorageCbcEncrypt(jwt, 'v10', 'mac-safe-storage-secret', 1003))

  // Aborting an in-flight interactive prompt kills the security child cleanly.
  const abortController = new AbortController()
  const started = nextKeychainPrompt()
  const abortedRead = readCursorAuthSession({
    ...desktopSessionOptions(),
    prompt: new CursorKeychainPrompt(abortController.signal)
  })
  const child = await started
  abortController.abort()
  expect(child.kill).toHaveBeenCalledTimes(1)
  expect(await abortedRead).toMatchObject({
    status: 'error',
    failureKind: 'keychain-unavailable'
  })

  // Already-aborted signals never spawn security.
  expect(
    await readCursorAuthSession({
      ...desktopSessionOptions(),
      prompt: new CursorKeychainPrompt(abortController.signal)
    })
  ).toMatchObject({
    status: 'error',
    failureKind: 'keychain-unavailable'
  })
  expect(execFile).toHaveBeenCalledTimes(1)

  // Denial on an explicit click is not re-prompted by background/Refresh All reads, only by a fresh click.
  const deniedStarted = nextKeychainPrompt()
  const deniedRead = readCursorAuthSession({
    ...desktopSessionOptions(),
    prompt: new CursorKeychainPrompt(new AbortController().signal)
  })
  ;(await deniedStarted).finish(new Error('denied'))
  expect(await deniedRead).toMatchObject({
    status: 'error',
    failureKind: 'keychain-unavailable'
  })
  expect(
    await readCursorAuthSession({ ...desktopSessionOptions(), retryLinuxKeyringError: true })
  ).toMatchObject({
    status: 'error',
    failureKind: 'keychain-unavailable'
  })
  expect(execFile).toHaveBeenCalledTimes(2)

  const retryStarted = nextKeychainPrompt()
  const retryRead = readCursorAuthSession({
    ...desktopSessionOptions(),
    prompt: new CursorKeychainPrompt(new AbortController().signal)
  })
  ;(await retryStarted).finish(null, 'mac-safe-storage-secret\n')
  expect(await retryRead).toMatchObject({
    status: 'ok',
    session: { source: 'desktop', token: { raw: jwt } }
  })
  expect(execFile).toHaveBeenCalledTimes(3)
})
