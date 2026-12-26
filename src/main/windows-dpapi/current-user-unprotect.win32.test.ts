import { randomBytes } from 'node:crypto'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  loadWindowsSecurity,
  resetWindowsSecurityLoadForTests,
  type WindowsSecurity
} from '../../shared/secure-storage/windows-security-addon'
import { unprotectWindowsDpapiCurrentUser } from './current-user-unprotect'

/**
 * Real DPAPI round-trip through the native addon that replaced the PowerShell Add-Type path (#18670).
 * A fake addon cannot prove the native CryptProtectData/CryptUnprotectData contract or the base64
 * plumbing the key read depends on. Windows only.
 */
const describeOnWindows = process.platform === 'win32' ? describe : describe.skip

describeOnWindows('Windows DPAPI current-user unprotect against the real addon', () => {
  let addon: WindowsSecurity['addon']

  beforeAll(() => {
    const loaded = loadWindowsSecurity()
    if ('error' in loaded) {
      throw new Error(`the windows-security addon did not load: ${loaded.error}`)
    }
    addon = loaded.addon
  })

  afterEach(() => {
    resetWindowsSecurityLoadForTests()
  })

  it('decrypts what it encrypted, as the key read receives it (base64)', async () => {
    const plaintext = randomBytes(96)
    const protectedBlob = Buffer.from(addon.dpapiProtectData(plaintext))
    expect(protectedBlob.equals(plaintext)).toBe(false)

    const decrypted = await unprotectWindowsDpapiCurrentUser(protectedBlob.toString('base64'))
    expect(decrypted).not.toBeNull()
    expect(decrypted?.equals(plaintext)).toBe(true)
  })

  it('returns null when DPAPI refuses a non-DPAPI blob rather than throwing', async () => {
    expect(await unprotectWindowsDpapiCurrentUser(randomBytes(64).toString('base64'))).toBeNull()
  })
})
