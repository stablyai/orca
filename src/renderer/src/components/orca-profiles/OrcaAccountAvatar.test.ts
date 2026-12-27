// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcaAccountAvatarLifecycle } from '#shared/orca-profiles/orca-account-avatar-lifecycle'
import {
  applyOrcaAccountAvatarLifecycle,
  beginOrcaAccountAvatarWrite,
  commitOrcaAccountAvatarWrite,
  restoreDefaultOrcaAccountAvatar
} from '@/store/slices/orca-profiles/orca-account-avatar-storage'

const KEY = 'orca:account-avatar:["https://cloud.example","user-1"]'
const OTHER_KEY = 'orca:account-avatar:["https://cloud.example","user-2"]'
const ORIGINAL = 'data:image/png;base64,original'
const REPLACEMENT = 'data:image/png;base64,replacement'

function lifecycle(
  generation: number,
  phase: OrcaAccountAvatarLifecycle['phase'],
  authorityId = 'main-1',
  userId = 'user-1'
): OrcaAccountAvatarLifecycle {
  return {
    authorityId,
    generation,
    account: { signInOrigin: 'https://cloud.example', userId },
    phase
  }
}

function readAvatar(): string | null {
  return localStorage.getItem(KEY)
}

beforeEach(() => {
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request: (_name: string, run: () => unknown) => Promise.resolve().then(run) }
  })
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { orcaProfiles: { canCommitAvatar: vi.fn(async () => true) } }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('Orca account avatar storage races', () => {
  it('fences main-owned sign-out across windows, RPC, restarts, and same-account sign-in', async () => {
    localStorage.setItem(KEY, ORIGINAL)
    const pending = await beginOrcaAccountAvatarWrite(KEY)
    await applyOrcaAccountAvatarLifecycle(lifecycle(1, 'sign-out-started'))
    await expect(commitOrcaAccountAvatarWrite(pending, REPLACEMENT)).resolves.toBe(false)

    const afterStart = await beginOrcaAccountAvatarWrite(KEY)
    await expect(commitOrcaAccountAvatarWrite(afterStart, REPLACEMENT)).resolves.toBe(false)

    await applyOrcaAccountAvatarLifecycle(lifecycle(2, 'signed-in'))
    await applyOrcaAccountAvatarLifecycle(lifecycle(1, 'signed-out'))
    const afterNewSignIn = await beginOrcaAccountAvatarWrite(KEY)
    await expect(commitOrcaAccountAvatarWrite(afterNewSignIn, REPLACEMENT)).resolves.toBe(true)

    await applyOrcaAccountAvatarLifecycle(lifecycle(3, 'sign-out-started'))
    await applyOrcaAccountAvatarLifecycle(lifecycle(1, 'signed-in', 'main-2'))
    const afterMainRestart = await beginOrcaAccountAvatarWrite(KEY)
    await expect(commitOrcaAccountAvatarWrite(afterMainRestart, ORIGINAL)).resolves.toBe(true)
  })

  it('merges a multi-account snapshot with a newer live event per account', async () => {
    await applyOrcaAccountAvatarLifecycle(lifecycle(2, 'signed-in', 'main-1', 'user-2'))
    await Promise.all([
      applyOrcaAccountAvatarLifecycle(lifecycle(1, 'signed-out')),
      applyOrcaAccountAvatarLifecycle(lifecycle(1, 'signed-out', 'main-1', 'user-2'))
    ])

    const accountA = await beginOrcaAccountAvatarWrite(KEY)
    const accountB = await beginOrcaAccountAvatarWrite(OTHER_KEY)
    await expect(commitOrcaAccountAvatarWrite(accountA, ORIGINAL)).resolves.toBe(false)
    await expect(commitOrcaAccountAvatarWrite(accountB, ORIGINAL)).resolves.toBe(true)
  })

  it('rejects a commit when main fenced sign-out before the event callback runs', async () => {
    await applyOrcaAccountAvatarLifecycle(lifecycle(1, 'signed-in', 'gate-main'))
    const pending = await beginOrcaAccountAvatarWrite(KEY)
    const gate = vi.fn(async () => false)
    window.api.orcaProfiles.canCommitAvatar = gate

    await expect(commitOrcaAccountAvatarWrite(pending, REPLACEMENT)).resolves.toBe(false)
    expect(gate).toHaveBeenCalledWith({
      signInOrigin: 'https://cloud.example',
      userId: 'user-1'
    })
    expect(readAvatar()).toBeNull()
  })

  it('fails closed when lifecycle persistence or pending-token cleanup fails', async () => {
    const storage = localStorage
    const pending = await beginOrcaAccountAvatarWrite(KEY)
    vi.stubGlobal('localStorage', {
      getItem: storage.getItem.bind(storage),
      setItem: (key: string, value: string) => {
        if (key.startsWith('orca:account-avatar-lifecycle:')) {
          throw new Error('quota exceeded')
        }
        storage.setItem(key, value)
      },
      removeItem: () => {
        throw new Error('storage unavailable')
      }
    })
    await expect(
      applyOrcaAccountAvatarLifecycle(lifecycle(1, 'sign-out-started', 'storage-main'))
    ).rejects.toThrow()

    vi.unstubAllGlobals()
    await expect(commitOrcaAccountAvatarWrite(pending, REPLACEMENT)).resolves.toBe(false)
    expect(readAvatar()).toBeNull()
  })

  it('supports default restore, failed sign-out retry, storage failure, and normal retry', async () => {
    await applyOrcaAccountAvatarLifecycle(lifecycle(1, 'sign-out-started'))
    await applyOrcaAccountAvatarLifecycle(lifecycle(2, 'sign-out-failed'))
    const afterFailure = await beginOrcaAccountAvatarWrite(KEY)
    await expect(commitOrcaAccountAvatarWrite(afterFailure, ORIGINAL)).resolves.toBe(true)

    const pendingAtReset = await beginOrcaAccountAvatarWrite(KEY)
    await restoreDefaultOrcaAccountAvatar(KEY)
    await expect(commitOrcaAccountAvatarWrite(pendingAtReset, REPLACEMENT)).resolves.toBe(false)
    expect(readAvatar()).toBeNull()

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

    vi.unstubAllGlobals()
    const retry = await beginOrcaAccountAvatarWrite(KEY)
    await expect(commitOrcaAccountAvatarWrite(retry, REPLACEMENT)).resolves.toBe(true)
    expect(readAvatar()).toBe(REPLACEMENT)
  })
})
