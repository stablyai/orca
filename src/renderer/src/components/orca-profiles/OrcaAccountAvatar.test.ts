// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  beginOrcaAccountAvatarSignOut,
  beginOrcaAccountAvatarWrite,
  clearOrcaAccountAvatarSignOut,
  commitOrcaAccountAvatarWrite,
  completeOrcaAccountAvatarSignOut,
  restoreDefaultOrcaAccountAvatar
} from '@/store/slices/orca-profiles/orca-account-avatar-storage'

const KEY = 'orca:account-avatar:["https://cloud.example","user-1"]'
const ORIGINAL = 'data:image/png;base64,original'
const REPLACEMENT = 'data:image/png;base64,replacement'

function readAvatar(): string | null {
  return localStorage.getItem(KEY)
}

beforeEach(() => {
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request: (_name: string, run: () => unknown) => Promise.resolve().then(run) }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('Orca account avatar storage races', () => {
  it('rejects writes pending across sign-out and another window restoring the default', async () => {
    localStorage.setItem(KEY, ORIGINAL)
    const pendingAtSignOut = await beginOrcaAccountAvatarWrite(KEY)
    const signOut = await beginOrcaAccountAvatarSignOut(KEY)
    await expect(commitOrcaAccountAvatarWrite(pendingAtSignOut, REPLACEMENT)).resolves.toBe(false)
    expect(readAvatar()).toBe(ORIGINAL)

    const startedAfterSignOut = await beginOrcaAccountAvatarWrite(KEY)
    await expect(commitOrcaAccountAvatarWrite(startedAfterSignOut, REPLACEMENT)).resolves.toBe(
      false
    )
    expect(readAvatar()).toBe(ORIGINAL)

    await completeOrcaAccountAvatarSignOut(signOut, false)
    const retryAfterFailedSignOut = await beginOrcaAccountAvatarWrite(KEY)
    await expect(commitOrcaAccountAvatarWrite(retryAfterFailedSignOut, REPLACEMENT)).resolves.toBe(
      true
    )
    expect(readAvatar()).toBe(REPLACEMENT)

    const successfulSignOut = await beginOrcaAccountAvatarSignOut(KEY)
    await completeOrcaAccountAvatarSignOut(successfulSignOut, true)
    const whileSignedOut = await beginOrcaAccountAvatarWrite(KEY)
    await expect(commitOrcaAccountAvatarWrite(whileSignedOut, REPLACEMENT)).resolves.toBe(false)
    await clearOrcaAccountAvatarSignOut(KEY)

    const pendingAtReset = await beginOrcaAccountAvatarWrite(KEY)
    await restoreDefaultOrcaAccountAvatar(KEY)
    await expect(commitOrcaAccountAvatarWrite(pendingAtReset, REPLACEMENT)).resolves.toBe(false)
    expect(readAvatar()).toBeNull()
  })

  it('saves a normal selection and lets a failed write retry with a new ticket', async () => {
    const first = await beginOrcaAccountAvatarWrite(KEY)
    await expect(commitOrcaAccountAvatarWrite(first, ORIGINAL)).resolves.toBe(true)
    expect(readAvatar()).toBe(ORIGINAL)

    const storage = localStorage
    const failed = await beginOrcaAccountAvatarWrite(KEY)
    vi.stubGlobal('localStorage', {
      getItem: storage.getItem.bind(storage),
      setItem: () => {
        throw new Error('quota exceeded')
      },
      removeItem: storage.removeItem.bind(storage)
    })
    await expect(commitOrcaAccountAvatarWrite(failed, REPLACEMENT)).rejects.toThrow(
      'quota exceeded'
    )
    expect(readAvatar()).toBe(ORIGINAL)

    vi.unstubAllGlobals()
    const retry = await beginOrcaAccountAvatarWrite(KEY)
    await expect(commitOrcaAccountAvatarWrite(retry, REPLACEMENT)).resolves.toBe(true)
    expect(readAvatar()).toBe(REPLACEMENT)
  })
})
