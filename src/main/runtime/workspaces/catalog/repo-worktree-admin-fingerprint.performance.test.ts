// Follow-up to #52161 (issue #75112). Root admin reads can fill the pool before linked probes start.
import { expect, it, vi } from 'vitest'
import * as git from '../../../../shared/git/metadata/git-common-directory'
import { readRepoWorktreeAdminFingerprint } from './repo-worktree-admin-fingerprint'

it('keeps a libuv worker free when distinct repositories stall during Git directory lookup', async () => {
  const gate = Promise.withResolvers<null>()
  let active = 0
  let peak = 0
  const lookup = vi.spyOn(git, 'resolveGitCommonDirectory').mockImplementation(async () => {
    peak = Math.max(peak, ++active)
    try {
      return await gate.promise
    } finally {
      active--
    }
  })
  vi.useFakeTimers()
  const scans = Promise.all(
    Array.from({ length: 7 }, (_, i) => readRepoWorktreeAdminFingerprint(`/mnt/repo-${i}`))
  )
  try {
    await vi.runAllTimersAsync()
    expect(peak).toBe(3)
  } finally {
    gate.resolve(null)
    await scans
    lookup.mockRestore()
    vi.useRealTimers()
  }
})
