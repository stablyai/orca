import type * as ChildProcess from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCipheriv, pbkdf2Sync, randomBytes } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { readCursorDesktopProfile } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import type * as Keychain from '../../../macos-keychain/generic-password'
import { CursorKeychainPrompt } from './cursor-keychain-prompt'
import {
  resetWindowsSecurityLoadForTests,
  setWindowsSecurityForTests
} from '../../../../shared/secure-storage/windows-security-addon'
import { createFakeWindowsSecurity } from '../../../../shared/secure-storage/windows-security-addon.test-fixture'
import { readCursorAuthSession } from './cursor-auth'
import { fetchCursorRateLimits } from './cursor-fetcher'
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

it('reads the cursor-agent token from auth.dpapi when auth.json points to the Windows secret store', async () => {
  // cursor-agent 2026.11.22 writes {version:1,dpapi} next to auth.json and leaves only the marker there.
  const blob = 'AQAAANCMnd8BFdERjHoAwE/Cl+sBAAAA'
  writeFileSync(join(dir, 'auth.json'), JSON.stringify({ storedIn: 'os-secret-store' }))
  writeFileSync(join(dir, 'auth.dpapi'), JSON.stringify({ version: 1, dpapi: blob }))
  const plaintext = JSON.stringify({ accessToken: jwt, refreshToken: 'r' })
  fakeWindowsDpapi(Buffer.from(plaintext))

  const result = await readCursorAuthSession({
    cliAuthPath: join(dir, 'auth.json'),
    cliConfigPath: join(dir, 'cli-config.json'),
    desktopStateDbPath: join(dir, 'state.vscdb')
  })

  expect(result).toMatchObject({
    status: 'ok',
    session: { source: 'cli', token: { raw: jwt, subject: 'auth0|user_1' } }
  })
})

it('reads auth.json and cli-config.json saved with a UTF-8 BOM', async () => {
  writeFileSync(join(dir, 'auth.json'), `\uFEFF${JSON.stringify({ accessToken: jwt })}`)
  writeFileSync(
    join(dir, 'cli-config.json'),
    `\uFEFF${JSON.stringify({ authInfo: { email: 'bom@example.com', displayName: 'BOM User' } })}`
  )

  const result = await readCursorAuthSession({
    cliAuthPath: join(dir, 'auth.json'),
    cliConfigPath: join(dir, 'cli-config.json'),
    desktopStateDbPath: join(dir, 'state.vscdb')
  })

  expect(result).toMatchObject({
    status: 'ok',
    session: {
      source: 'cli',
      token: { raw: jwt, subject: 'auth0|user_1' },
      email: 'bom@example.com',
      displayName: 'BOM User'
    }
  })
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

it('reports a failed encryption-key read instead of expired-login guidance', async () => {
  writeLocalState(dir, Buffer.concat([Buffer.from('DPAPI'), randomBytes(29)]))
  ideProfile(safeStorageEncrypt(jwt, randomBytes(32)))
  const expired = `e30.${Buffer.from(JSON.stringify({ sub: 'auth0|user_stale', exp: 1 })).toString(
    'base64url'
  )}.sig`
  writeFileSync(join(dir, 'auth.json'), JSON.stringify({ accessToken: expired }))
  // The native DPAPI addon is unavailable, so the key read throws rather than returning a key.
  setWindowsSecurityForTests(null, 'addon unavailable for test')

  expect(await readCursorAuthSession(desktopSessionOptions())).toEqual({
    status: 'error',
    error: 'Unable to read the Cursor IDE encryption key'
  })
})

it('reuses a cached Linux keyring error on normal reads but recovers on retryLinuxKeyringError after unlock', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
  const authPath = join(dir, 'auth.json')
  writeFileSync(authPath, JSON.stringify({ storedIn: 'os-secret-store' }))
  const lockedOutput = '[/org/freedesktop/secrets/collection/login/1]\nlabel = cursor\n'
  const unlockedOutput = `[/org/freedesktop/secrets/collection/login/1]\nsecret = ${JSON.stringify({ accessToken: jwt })}\n`
  vi.mocked(runProcess)
    .mockResolvedValueOnce({
      code: 0,
      signal: null,
      stdout: lockedOutput,
      stderr: '',
      timedOut: false
    })
    .mockResolvedValueOnce({
      code: 0,
      signal: null,
      stdout: unlockedOutput,
      stderr: '',
      timedOut: false
    })

  const options = {
    cliAuthPath: authPath,
    cliConfigPath: join(dir, 'cli-config.json'),
    desktopStateDbPath: join(dir, 'state.vscdb')
  }
  const first = await readCursorAuthSession(options)
  expect(first.status).toBe('error')

  // Background poll reuses the cached error without re-running secret-tool while auth.json mtime is unchanged.
  const second = await readCursorAuthSession(options)
  expect(second).toEqual(first)
  expect(vi.mocked(runProcess)).toHaveBeenCalledTimes(1)

  // Explicit user refresh bypasses the settled error and caches the unlocked token for subsequent reads.
  const retried = await readCursorAuthSession({ ...options, retryLinuxKeyringError: true })
  expect(retried).toMatchObject({
    status: 'ok',
    session: { source: 'keychain', token: { raw: jwt } }
  })
  expect(vi.mocked(runProcess)).toHaveBeenCalledTimes(2)

  // Subsequent normal read hits the newly cached ok token without calling secret-tool again.
  const afterUnlock = await readCursorAuthSession(options)
  expect(afterUnlock).toEqual(retried)
  expect(vi.mocked(runProcess)).toHaveBeenCalledTimes(2)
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
    timeout: number
    finish: (error: Error | null, stdout?: string) => void
    kill: () => void
  }>()
  execFile.mockImplementationOnce((_file, _args, { timeout }, finish) => {
    const kill = vi.fn(() => queueMicrotask(() => finish(new Error('killed'))))
    started.resolve({ timeout, finish, kill })
    return { kill }
  })
  return started.promise
}

function macIde() {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  ideProfile(safeStorageCbcEncrypt(jwt, 'v10', 'fixture', 1003))
  const options = desktopSessionOptions()
  const click = (prompt = new CursorKeychainPrompt(new AbortController().signal)) =>
    readCursorAuthSession({ ...options, prompt })
  return { options, click }
}

it.each(['watchdog', 'SIGTERM'])(
  'recovers once when an overlapping short lookup hits %s',
  async (cause) => {
    const { options, click } = macIde()
    const first = nextKeychainPrompt()
    const poll = readCursorAuthSession(options)
    const short = await first
    const replacement = nextKeychainPrompt()
    const refresh = Promise.all([click(), click()])
    await vi.waitFor(() => expect(readCursorDesktopProfile).toHaveBeenCalledTimes(3))
    if (cause === 'watchdog') {
      await vi.advanceTimersToNextTimerAsync()
      expect(short.kill).toHaveBeenCalledOnce()
    } else {
      short.finish(Object.assign(new Error('timeout'), { killed: true, signal: 'SIGTERM' }))
    }
    expect(await poll).toMatchObject({ status: 'error' })
    const long = await replacement
    expect(long.timeout).toBeGreaterThan(short.timeout)
    await vi.advanceTimersByTimeAsync(short.timeout)
    expect(long.kill).not.toHaveBeenCalled()
    expect(await readCursorAuthSession({ ...options, retryLinuxKeyringError: true })).toMatchObject(
      { status: 'error' }
    )
    long.finish(null, 'fixture')
    expect(await refresh).toMatchObject([{ status: 'ok' }, { status: 'ok' }])
    expect(await readCursorAuthSession(options)).toMatchObject({ status: 'ok' })
    expect(execFile).toHaveBeenCalledTimes(2)
  }
)

it('joins a pending desktop prompt through timeout without replacing it', async () => {
  const { click } = macIde()
  const started = nextKeychainPrompt()
  const first = click()
  const child = await started
  const second = click()
  await vi.waitFor(() => expect(readCursorDesktopProfile).toHaveBeenCalledTimes(2))
  await vi.advanceTimersToNextTimerAsync()
  expect(child.kill).toHaveBeenCalledOnce()
  expect(await Promise.all([first, second])).toMatchObject([
    { status: 'error', failureKind: 'keychain-unavailable' },
    { status: 'error', failureKind: 'keychain-unavailable' }
  ])
  expect(execFile).toHaveBeenCalledOnce()
})

it('honors denial across overlap, forced full and RPC reads until another desktop click', async () => {
  const { options, click } = macIde()
  const started = nextKeychainPrompt()
  const poll = readCursorAuthSession(options)
  const child = await started
  const overlap = click()
  child.finish(new Error('denied'))
  expect(await poll).toMatchObject({ status: 'error' })
  expect(await overlap).toMatchObject({ status: 'error' })
  for (const retryLinuxKeyringError of [false, true]) {
    expect(await readCursorAuthSession({ ...options, retryLinuxKeyringError })).toMatchObject({
      status: 'error'
    })
  }
  expect(execFile).toHaveBeenCalledOnce()
  const retry = nextKeychainPrompt()
  const fresh = click()
  ;(await retry).finish(new Error('denied'))
  expect(await fresh).toMatchObject({ status: 'error' })
  expect(await readCursorAuthSession({ ...options, retryLinuxKeyringError: true })).toMatchObject({
    status: 'error'
  })
  expect(execFile).toHaveBeenCalledTimes(2)
})

it('keeps a rotated IDE login retryable after denial without prompting on Refresh All', async () => {
  const { click, options } = macIde()
  const initial = nextKeychainPrompt()
  const first = click()
  ;(await initial).finish(null, 'fixture')
  expect(await first).toMatchObject({ status: 'ok' })
  ideProfile(safeStorageCbcEncrypt(jwt, 'v10', 'rotated', 1003))
  const refreshAll = async () => {
    const authReadResult = await readCursorAuthSession({ ...options, retryLinuxKeyringError: true })
    return fetchCursorRateLimits({ authReadResult })
  }
  const retryable = {
    provider: 'cursor',
    status: 'error',
    usageMetadata: { failureKind: 'keychain-unavailable' }
  }
  expect(await refreshAll()).toMatchObject(retryable)
  expect(execFile).toHaveBeenCalledOnce()
  const denied = nextKeychainPrompt()
  const attempt = click()
  ;(await denied).finish(new Error('denied'))
  expect(await attempt).toMatchObject({ status: 'error' })
  expect(await refreshAll()).toMatchObject(retryable)
  expect(execFile).toHaveBeenCalledTimes(2)
  const replacement = nextKeychainPrompt()
  const recovery = click()
  ;(await replacement).finish(null, 'rotated')
  expect(await recovery).toMatchObject({ status: 'ok' })
  expect(await readCursorAuthSession(options)).toMatchObject({ status: 'ok' })
  expect(execFile).toHaveBeenCalledTimes(3)
  vi.mocked(readCursorDesktopProfile).mockResolvedValueOnce({ status: 'missing' })
  expect(await refreshAll()).toMatchObject({
    status: 'unavailable',
    usageMetadata: { failureKind: 'missing-credentials' }
  })
})

it('keeps a fresh key for this click, then replaces it only within the remaining budget', async () => {
  const { click, options } = macIde()
  const initial = nextKeychainPrompt()
  const first = click()
  ;(await initial).finish(null, 'old')
  expect(await first).toMatchObject({ status: 'error' })
  const prompt = new CursorKeychainPrompt(new AbortController().signal)
  await vi.advanceTimersByTimeAsync(prompt.deadline - performance.now() - 0.5)
  expect(await click(prompt)).toMatchObject({ status: 'error' })
  expect(await readCursorAuthSession({ ...options, retryLinuxKeyringError: true })).toMatchObject({
    status: 'error'
  })
  expect(execFile).toHaveBeenCalledOnce()
  const replacement = nextKeychainPrompt()
  const rotation = new CursorKeychainPrompt(new AbortController().signal)
  await vi.advanceTimersByTimeAsync(1.5)
  const reading = click(rotation)
  const child = await replacement
  expect(child.timeout).toBe(Math.floor(rotation.deadline - performance.now()))
  child.finish(null, 'fixture')
  expect(await reading).toMatchObject({ status: 'ok' })
  expect(execFile).toHaveBeenCalledTimes(2)
})

it('retains the forced IDE key retry on Linux', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
  ideProfile(safeStorageCbcEncrypt(jwt, 'v11', 'fixture', 1))
  vi.mocked(runProcess).mockRejectedValueOnce(new Error('locked'))
  const options = desktopSessionOptions()
  expect(await readCursorAuthSession(options)).toMatchObject({ status: 'error' })
  vi.mocked(runProcess).mockResolvedValue({
    code: 0,
    signal: null,
    stdout: 'secret = fixture\n',
    stderr: '',
    timedOut: false
  })
  expect(await readCursorAuthSession({ ...options, retryLinuxKeyringError: true })).toMatchObject({
    status: 'ok'
  })
})

it('decrypts cursor-safe-storage:v1: IDE tokens on macOS and Linux (#37785)', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  ideProfile(safeStorageCbcEncrypt(jwt, 'v10', 'mac-safe-storage-secret', 1003))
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

it('skips excluded tokens so a live IDE session can serve as 401 fallback (#30244)', async () => {
  const cliJwt = `e30.${Buffer.from(JSON.stringify({ sub: 'auth0|user_cli' })).toString('base64url')}.sig`
  writeFileSync(join(dir, 'auth.json'), JSON.stringify({ accessToken: cliJwt }))
  ideProfile(jwt)

  const primary = await readCursorAuthSession(desktopSessionOptions())
  expect(primary).toMatchObject({
    status: 'ok',
    session: { source: 'cli', token: { raw: cliJwt } }
  })

  const fallback = await readCursorAuthSession({
    ...desktopSessionOptions(),
    excludeTokens: new Set([cliJwt])
  })
  expect(fallback).toMatchObject({
    status: 'ok',
    session: { source: 'desktop', token: { raw: jwt } }
  })
})
