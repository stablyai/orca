import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createCipheriv, pbkdf2Sync, randomBytes } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { readCursorDesktopProfile } from '../../../foreign-sqlite-readers/foreign-sqlite-reader-spawn'
import * as macKeychain from '../../../macos-keychain/generic-password'
import {
  resetWindowsSecurityLoadForTests,
  setWindowsSecurityForTests
} from '../../../../shared/secure-storage/windows-security-addon'
import { createFakeWindowsSecurity } from '../../../../shared/secure-storage/windows-security-addon.test-fixture'
import { readCursorAuthSession, readCursorCliIdentity } from './cursor-auth'
import { BYTE_ORDER_MARK } from '../../../../shared/text/byte-order-mark'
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
vi.mock('../../../macos-keychain/generic-password', () => ({
  execSecurityCommand: vi.fn(),
  isKeychainNotFoundError: () => false,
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
  vi.mocked(macKeychain.execSecurityCommand).mockReset()
  vi.mocked(macKeychain.readKeychainPassword).mockReset().mockResolvedValue(null)
})

afterEach(() => {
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

it('reads BOM-prefixed Cursor auth.json, auth.dpapi, and cli-config.json files', async () => {
  const blob = 'AQAAANCMnd8BFdERjHoAwE/Cl+sBAAAA'
  writeFileSync(
    join(dir, 'auth.json'),
    `${BYTE_ORDER_MARK}${JSON.stringify({ storedIn: 'os-secret-store' })}`
  )
  writeFileSync(
    join(dir, 'auth.dpapi'),
    `${BYTE_ORDER_MARK}${JSON.stringify({ version: 1, dpapi: blob })}`
  )
  writeFileSync(
    join(dir, 'cli-config.json'),
    `${BYTE_ORDER_MARK}${JSON.stringify({ authInfo: { email: 'bom@example.com', displayName: 'Bom' } })}`
  )
  fakeWindowsDpapi(Buffer.from(JSON.stringify({ accessToken: jwt })))

  expect(await readCursorCliIdentity(join(dir, 'cli-config.json'))).toMatchObject({
    email: 'bom@example.com',
    displayName: 'Bom'
  })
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

it('decrypts cursor-safe-storage:v1: IDE tokens on macOS and Linux (#37785)', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
  ideProfile(safeStorageCbcEncrypt(jwt, 'v10', 'mac-safe-storage-secret', 1003))
  vi.mocked(macKeychain.execSecurityCommand).mockResolvedValueOnce({
    stdout: 'mac-safe-storage-secret\n',
    stderr: ''
  })
  expect(await readCursorAuthSession(desktopSessionOptions())).toMatchObject({
    status: 'ok',
    session: { source: 'desktop', token: { raw: jwt } }
  })
  // Cached macOS key avoids spawning security again on subsequent polls.
  expect(await readCursorAuthSession(desktopSessionOptions())).toMatchObject({
    status: 'ok',
    session: { source: 'desktop', token: { raw: jwt } }
  })
  expect(vi.mocked(macKeychain.execSecurityCommand)).toHaveBeenCalledTimes(1)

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
