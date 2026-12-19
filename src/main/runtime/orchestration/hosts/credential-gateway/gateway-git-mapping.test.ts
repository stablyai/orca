import { describe, expect, it } from 'vitest'
import { acceptableWorkerBranch } from './gateway-git-mapping'

describe('acceptableWorkerBranch', () => {
  it('accepts a worker branch and refuses protected, base and malformed ones', () => {
    expect(acceptableWorkerBranch('refs/heads/fix/login-retry', 'origin/main')).toBe(
      'fix/login-retry'
    )
    for (const bad of [
      'main',
      'MASTER',
      'HEAD',
      'release',
      'feature/x/',
      '-rf',
      'a..b',
      'x.lock',
      'a b',
      ''
    ]) {
      expect(acceptableWorkerBranch(bad, null)).toBeNull()
    }
    expect(acceptableWorkerBranch('stable-2', 'refs/remotes/upstream/stable-2')).toBeNull()
    expect(acceptableWorkerBranch(null, null)).toBeNull()
  })
})
