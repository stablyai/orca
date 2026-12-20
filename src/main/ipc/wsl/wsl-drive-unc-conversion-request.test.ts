import { describe, expect, it } from 'vitest'
import { parseWslDriveUncConversionRequest } from './wsl-drive-unc-conversion-request'

describe('the D1c convert request', () => {
  it("keeps the user's consent to rewrite worktree links, and only an explicit true", () => {
    const base = { distro: 'Ubuntu', repoIds: ['r1'] }
    expect(
      parseWslDriveUncConversionRequest({ ...base, acceptWorktreeLinks: true }).acceptWorktreeLinks
    ).toBe(true)
    expect(
      parseWslDriveUncConversionRequest({ ...base, acceptWorktreeLinks: 'yes' }).acceptWorktreeLinks
    ).toBe(false)
  })
})
