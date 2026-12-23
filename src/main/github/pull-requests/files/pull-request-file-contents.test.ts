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

function mockGitHub(
  compareFailure?: Error,
  readAt: (ref: string | null) => Promise<string> | undefined = () => undefined,
  contentType = 'application/vnd.github.raw; charset=utf-8'
): void {
  let pendingFailure = compareFailure
  vi.mocked(ghExecFileAsync).mockImplementation(async (args) => {
    const path = args.find((arg) => arg.startsWith('repos/')) ?? ''
    if (!path.includes('/compare/')) {
      const ref = new URLSearchParams(path.split('?')[1]).get('ref')
      const body = (await readAt(ref)) ?? `content at ${ref}`
      return {
        stdout: `HTTP/2.0 200 OK\nContent-Type: ${contentType}\r\nEtag: "1"\r\n\r\n${body}`,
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

it('reports a failed read of one side only after the other side has settled', async () => {
  const failedHeads = ['e'.repeat(40), 'f'.repeat(40)]
  const original = Promise.withResolvers<string>()
  mockGitHub(undefined, (ref) => {
    if (ref && failedHeads.includes(ref)) {
      return Promise.reject(new Error('HTTP 502'))
    }
    return ref === mergeBase ? original.promise : undefined
  })
  const settled = vi.fn()

  const contents = getPRFileContents({ ...request, headSha: failedHeads[0] })
  contents.catch(settled)
  // An added file has no other side, so its failed read is reported as soon as it fails.
  const added = { ...request, path: 'b.ts', status: 'added' as const, headSha: failedHeads[1] }
  await expect(getPRFileContents(added)).rejects.toThrow('HTTP 502')
  expect(settled).not.toHaveBeenCalled()

  original.resolve('original')
  await expect(contents).rejects.toThrow('HTTP 502')
})

it('shows the commit of a submodule but keeps the text of a file that imitates one', async () => {
  const path = 'vendor/library'
  const submoduleEntryJson = (sha: string): string =>
    JSON.stringify({
      name: 'library',
      path,
      sha,
      size: 0,
      html_url: null,
      type: 'submodule',
      submodule_git_url: null
    })
  const oldCommit = '1'.repeat(40)
  const newCommit = '2'.repeat(40)
  mockGitHub(
    undefined,
    async (ref) => submoduleEntryJson(ref === mergeBase ? oldCommit : newCommit),
    'application/json; charset=utf-8'
  )

  await expect(getPRFileContents({ ...request, path })).resolves.toMatchObject({
    original: `Subproject commit ${oldCommit}\n`,
    modified: `Subproject commit ${newCommit}\n`
  })

  const trackedJson = submoduleEntryJson(newCommit)
  mockGitHub(undefined, async () => trackedJson)
  await expect(getPRFileContents({ ...request, path, status: 'added' })).resolves.toMatchObject({
    modified: trackedJson
  })
})
