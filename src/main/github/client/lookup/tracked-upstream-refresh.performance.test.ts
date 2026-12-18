// #72568: adding review config must neither rescan live refs nor shorten the resolver TTL.
import { afterEach, expect, it, vi } from 'vitest'
import { getReviewBranchSource, getTrackedUpstreamBranch } from './tracked-upstream-branch'

const commands = vi.hoisted((): string[] => [])
vi.mock('../../../git/command-runner/git-exec-file', () => ({
  gitExecFileAsync: async ([command]: string[]) => {
    commands.push(command)
    if (command === 'for-each-ref') {
      return {
        stdout: ['a', 'b', 'c']
          .map((name) => `refs/heads/${name}\0refs/remotes/origin/${name}\n`)
          .join('')
      }
    }
    return {
      stdout: command === 'remote' ? 'origin\thttps://example.invalid/team/repo.git (fetch)' : ''
    }
  }
}))
vi.mock('../../repositories/local-git-config-signature', () => ({
  readLocalGitConfigSignature: async () => 'same-config'
}))

afterEach(() => {
  vi.restoreAllMocks()
  commands.length = 0
})

it.each([20_000, 9_000])(
  'only refreshes refs at 35s after a review upgrade at %i ms',
  async (upgradeAt) => {
    const repo = `/fixture/repo-${upgradeAt}`
    const clock = vi.spyOn(Date, 'now').mockReturnValue(0)
    await getTrackedUpstreamBranch(repo, 'a')
    expect(commands.splice(0)).toEqual(['for-each-ref'])
    clock.mockReturnValue(upgradeAt)
    await getReviewBranchSource(repo, 'b')
    expect(commands.splice(0)).toEqual(['config', 'remote'])
    clock.mockReturnValue(35_000)
    await getReviewBranchSource(repo, 'c')
    expect(commands).toEqual(['for-each-ref'])
  }
)
