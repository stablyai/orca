// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcaAccountAvatarSession } from '#shared/orca-profiles/orca-profiles'
import {
  beginOrcaAccountAvatarWrite,
  commitOrcaAccountAvatarWrite,
  restoreDefaultOrcaAccountAvatar
} from '@/store/slices/orca-profiles/orca-account-avatar-storage'

const KEY = 'orca:account-avatar:["https://cloud.example","user-1"]'
const ORIGINAL = 'data:image/png;base64,original'
const REPLACEMENT = 'data:image/png;base64,replacement'
const SIGNED_IN = {
  signInOrigin: 'https://cloud.example',
  userId: 'user-1',
  profileId: 'personal',
  generation: 1
}
let session: OrcaAccountAvatarSession | null

async function begin() {
  const write = await beginOrcaAccountAvatarWrite(KEY)
  if (!write) {
    throw new Error('Expected a connected account')
  }
  return write
}

beforeEach(() => {
  session = SIGNED_IN
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request: (_name: string, run: () => unknown) => Promise.resolve().then(run) }
  })
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { orcaProfiles: { avatarWriteSession: async () => session } }
  })
  localStorage.setItem(KEY, ORIGINAL)
})

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('Orca account avatar storage races', () => {
  it('refuses new selections, resets and pending writes when main is signing out', async () => {
    const pending = await begin()
    session = null
    expect(await beginOrcaAccountAvatarWrite(KEY)).toBeNull()
    expect(await restoreDefaultOrcaAccountAvatar(KEY)).toBe(false)
    expect(await commitOrcaAccountAvatarWrite(pending, REPLACEMENT)).toBe(false)
    expect(localStorage.getItem(KEY)).toBe(ORIGINAL)
  })

  it.each([
    { userId: 'user-2' },
    { signInOrigin: 'https://other.example' },
    { profileId: 'another-profile' },
    { generation: 2 }
  ])('discards a selection if the session changes while decoding (%j)', async (change) => {
    const pending = await begin()
    session = { ...SIGNED_IN, ...change }
    expect(await commitOrcaAccountAvatarWrite(pending, REPLACEMENT)).toBe(false)
    expect(localStorage.getItem(KEY)).toBe(ORIGINAL)
  })

  it('keeps a newer selection or reset from another window and allows retry after quota failure', async () => {
    const older = await begin()
    const newer = await begin()
    expect(await commitOrcaAccountAvatarWrite(older, REPLACEMENT)).toBe(false)
    expect(await restoreDefaultOrcaAccountAvatar(KEY)).toBe(true)
    expect(await commitOrcaAccountAvatarWrite(newer, REPLACEMENT)).toBe(false)
    expect(localStorage.getItem(KEY)).toBeNull()

    localStorage.setItem(KEY, ORIGINAL)
    const storage = localStorage
    const failed = await begin()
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
    vi.unstubAllGlobals()
    expect(localStorage.getItem(KEY)).toBe(ORIGINAL)
    expect(await commitOrcaAccountAvatarWrite(await begin(), REPLACEMENT)).toBe(true)
    expect(localStorage.getItem(KEY)).toBe(REPLACEMENT)
  })
})
