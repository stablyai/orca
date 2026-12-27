import { describe, expect, it } from 'vitest'
import { readSoleFormerBranchTip } from './former-branch-name'

describe('readSoleFormerBranchTip wildcard refspec matching', () => {
  it('does not treat overlapping prefix*suffix wildcards as matching a shorter branch name', async () => {
    const tip = 'a'.repeat(40)
    const runGit = async (args: string[]) => {
      if (args[0] === 'config' && args.includes('--get-all')) {
        return {
          stdout: '+refs/heads/feat/*:refs/heads/feat/*\n+refs/heads/feat/v*v:refs/heads/feat/v*v\n'
        }
      }
      if (args[0] === 'config' && args.includes('--get-regexp')) {
        return { stdout: 'branch.feat/v.merge\nrefs/heads/old-v\0' }
      }
      if (args[0] === 'for-each-ref') {
        return {
          stdout: [
            `refs/heads/feat/v refs/remotes/origin/old-v origin refs/heads/old-v ${'b'.repeat(40)}`,
            `refs/remotes/origin/old-v    ${tip}`
          ].join('\n')
        }
      }
      return { stdout: '' }
    }

    await expect(readSoleFormerBranchTip(runGit, 'feat/v', 'old-v')).resolves.toBe(tip)
  })
})
