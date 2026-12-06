import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import { REGISTRATION_ONLY_REMOVAL_REFUSAL } from '../../../shared/worktree/removal/removal'
import {
  assertRegistrationOnlyTarget,
  canUnregisterMissingCheckout
} from './local-worktree-removal-recovery'

const originalPlatform = process.platform
const missingPath = join(tmpdir(), 'orca-registration-only-missing-checkout')

function worktree(overrides: Partial<GitWorktreeInfo> = {}): GitWorktreeInfo {
  return {
    path: missingPath,
    head: 'abc123',
    branch: 'refs/heads/feature/gone',
    isBare: false,
    prunable: true,
    isMainWorktree: false,
    ...overrides
  }
}

function assertOnLocalHost(target: GitWorktreeInfo | null, wslDistro?: string): Promise<void> {
  return assertRegistrationOnlyTarget(target, wslDistro ? { wslDistro } : {})
}

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
})

describe('registration-only removal target', () => {
  it('allows a missing branch checkout', async () => {
    await expect(assertOnLocalHost(worktree())).resolves.toBeUndefined()
  })

  it('refuses an unregistered, main or detached checkout', async () => {
    await expect(assertOnLocalHost(null)).rejects.toThrow(REGISTRATION_ONLY_REMOVAL_REFUSAL)
    await expect(assertOnLocalHost(worktree({ isMainWorktree: true }))).rejects.toThrow(
      REGISTRATION_ONLY_REMOVAL_REFUSAL
    )
    await expect(assertOnLocalHost(worktree({ branch: '' }))).rejects.toThrow(
      REGISTRATION_ONLY_REMOVAL_REFUSAL
    )
  })

  it('refuses a WSL-authored POSIX checkout that native Windows Git cannot see', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
    const wslCheckout = worktree({ path: '/home/me/repo-feature' })

    await expect(assertOnLocalHost(wslCheckout)).rejects.toThrow(REGISTRATION_ONLY_REMOVAL_REFUSAL)
    expect(canUnregisterMissingCheckout(wslCheckout, { wslDistro: 'Ubuntu' })).toBe(true)
  })

  it('refuses a checkout whose folder is back, saying nothing was removed', async () => {
    const path = await mkdtemp(join(tmpdir(), 'orca-registration-only-back-'))
    try {
      await expect(assertOnLocalHost(worktree({ path }))).rejects.toThrow(
        /is still missing, so it removed nothing/
      )
    } finally {
      await rm(path, { recursive: true, force: true })
    }
  })
})
