import { describe, expect, it } from 'vitest'
import { publishableBranchNameTaken, resolveUniqueBranchName } from './branch-rename'

// Git is unreachable for every command, e.g. the repository's disk went away mid-rename.
const failingExec = async (): Promise<never> => {
  throw new Error('fatal: not a git repository')
}

describe('publishable branch name checks when Git fails', () => {
  it('reports the failure instead of calling the name taken', async () => {
    await expect(publishableBranchNameTaken(failingExec, 'fix-login')).rejects.toThrow(
      'not a git repository'
    )
  })

  it('does not settle on "no distinct name" after trying every suffix', async () => {
    await expect(
      resolveUniqueBranchName(
        [failingExec],
        'fix-login',
        (leaf) => leaf,
        'nautilus',
        publishableBranchNameTaken
      )
    ).rejects.toThrow('not a git repository')
  })
})
