import { expect, it, vi } from 'vitest'
import { getPRFileContents } from './pull-request-file-contents'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'

vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: vi.fn()
}))

const baseTip = 'b'.repeat(40)
const mergeBase = 'a'.repeat(40)
const headSha = 'c'.repeat(40)
const request = {
  repoPath: '/repo',
  prRepo: { owner: 'acme', repo: 'project', host: 'github.com' },
  prNumber: 7,
  path: 'a.ts',
  status: 'modified' as const,
  headSha,
  baseSha: baseTip
}

function mockGitHub(compareFailure?: Error): void {
  let pendingFailure = compareFailure
  vi.mocked(ghExecFileAsync).mockImplementation(async (args) => {
    const path = args.find((arg) => arg.startsWith('repos/')) ?? ''
    if (!path.includes('/compare/')) {
      return {
        stdout: `content at ${new URLSearchParams(path.split('?')[1]).get('ref')}`,
        stderr: ''
      }
    }
    const failure = pendingFailure
    pendingFailure = undefined
    if (failure) {
      throw failure
    }
    return { stdout: `${mergeBase}\n`, stderr: '' }
  })
}

it('diffs a PR file from the merge base, not from newer base branch commits', async () => {
  mockGitHub()

  await expect(getPRFileContents(request)).resolves.toMatchObject({
    original: `content at ${mergeBase}`,
    modified: `content at ${headSha}`
  })
})

it('reports a failed merge base lookup and looks it up again on retry', async () => {
  mockGitHub(new Error('HTTP 502'))
  const other = { ...request, headSha: 'd'.repeat(40) }

  await expect(getPRFileContents(other)).rejects.toThrow('HTTP 502')
  await expect(getPRFileContents(other)).resolves.toMatchObject({
    original: `content at ${mergeBase}`
  })
})
