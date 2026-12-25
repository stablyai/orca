import { describe, expect, it } from 'vitest'
import { parseWslDriveUncConversionRequest } from './wsl-drive-unc-conversion-request'

describe('the drive-path convert request', () => {
  it('keeps the worktree paths the user agreed to, and nothing that is not a path list', () => {
    const base = { distro: 'Ubuntu', repoIds: ['r1'] }
    expect(
      parseWslDriveUncConversionRequest({ ...base, acceptWorktreeLinks: ['C:\\src\\wt'] })
        .acceptWorktreeLinks
    ).toEqual(['C:\\src\\wt'])
    expect(
      parseWslDriveUncConversionRequest({ ...base, acceptWorktreeLinks: true }).acceptWorktreeLinks
    ).toBeUndefined()
  })
})
