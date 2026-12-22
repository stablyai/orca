import { beforeEach, expect, it, vi } from 'vitest'
import { getMRFileContents } from './mr-file-contents'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import { acquire, release } from '../requests/glab-request-admission'
import type { GitLabMRFile } from '../../../shared/gitlab/gitlab-types'

vi.mock('../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: vi.fn()
}))

const projectRef = { host: 'git.example.com', path: 'team/app' }
const baseSha = 'a'.repeat(40)
const headSha = 'b'.repeat(40)
const rawFiles = new Map([
  [`projects/team%2Fapp/repository/files/src%2Fold%20name.ts/raw?ref=${baseSha}`, 'old text\n'],
  [`projects/team%2Fapp/repository/files/src%2Fnew.ts/raw?ref=${headSha}`, 'new text\n'],
  [`projects/team%2Fapp/repository/files/logo.png/raw?ref=${headSha}`, 'PNG\u0000\u0001'],
  [`projects/team%2Fapp/repository/files/logo.png/raw?ref=${baseSha}`, 'PNG\u0000\u0002']
])

beforeEach(() => {
  vi.mocked(glabExecFileAsync).mockReset()
  vi.mocked(glabExecFileAsync).mockImplementation(async (args) => {
    const endpoint = args.at(-1) ?? ''
    const stdout = rawFiles.get(endpoint)
    if (stdout === undefined) {
      throw Object.assign(new Error('glab: HTTP 404'), { stderr: 'glab: HTTP 404\n', stdout: '' })
    }
    return { stdout, stderr: '' }
  })
})

const read = (file: { path: string; oldPath?: string; status: GitLabMRFile['status'] }) =>
  getMRFileContents('/repo', {
    projectRef,
    path: file.path,
    oldPath: file.oldPath,
    status: file.status,
    baseSha,
    headSha
  })

const endpoints = () => vi.mocked(glabExecFileAsync).mock.calls.map(([args]) => args.at(-1))

it('reads the old path at the base commit and the new path at the head commit', async () => {
  await expect(
    read({ path: 'src/new.ts', oldPath: 'src/old name.ts', status: 'renamed' })
  ).resolves.toEqual({
    original: 'old text\n',
    modified: 'new text\n',
    originalIsBinary: false,
    modifiedIsBinary: false
  })
  expect(endpoints().sort()).toEqual(
    [
      `projects/team%2Fapp/repository/files/src%2Fnew.ts/raw?ref=${headSha}`,
      `projects/team%2Fapp/repository/files/src%2Fold%20name.ts/raw?ref=${baseSha}`
    ].sort()
  )
})

it('reads only the side that exists for added and deleted files', async () => {
  await expect(read({ path: 'src/new.ts', status: 'added' })).resolves.toMatchObject({
    original: '',
    modified: 'new text\n'
  })
  await expect(read({ path: 'src/old name.ts', status: 'removed' })).resolves.toMatchObject({
    original: 'old text\n',
    modified: ''
  })
  expect(endpoints()).toHaveLength(2)
})

it('marks binary content and content past the read limit instead of showing it', async () => {
  await expect(read({ path: 'logo.png', status: 'modified' })).resolves.toEqual({
    original: '',
    modified: '',
    originalIsBinary: true,
    modifiedIsBinary: true
  })
  // The shape execFileCaptureToTermination rejects with when output passes maxBuffer.
  vi.mocked(glabExecFileAsync).mockRejectedValue(
    Object.assign(new Error('glab produced more than 8388608 bytes of output.'), {
      outputTruncated: true,
      stdout: '',
      stderr: ''
    })
  )
  await expect(read({ path: 'big.json', status: 'added' })).resolves.toMatchObject({
    modified: '',
    modifiedTooLarge: true
  })
})

it('fails rather than showing a missing file as empty', async () => {
  await expect(read({ path: 'src/missing.ts', status: 'modified' })).rejects.toThrow('HTTP 404')
})

it('holds the GitLab slot until both sides settle when one side fails first', async () => {
  const pendingHeads: (() => void)[] = []
  vi.mocked(glabExecFileAsync).mockImplementation((args) => {
    if ((args.at(-1) ?? '').endsWith(`ref=${baseSha}`)) {
      return Promise.reject(new Error('glab: HTTP 404'))
    }
    return new Promise((resolve) => {
      pendingHeads.push(() => resolve({ stdout: 'head text\n', stderr: '' }))
    })
  })
  const reads = Array.from({ length: 4 }, (_, i) =>
    read({ path: `src/file-${i}.ts`, status: 'modified' })
  )
  const settled = Promise.allSettled(reads)
  await new Promise((resolve) => setTimeout(resolve, 0))

  await expect(acquire(50)).rejects.toThrow('Timed out waiting for a GitLab operation slot.')
  pendingHeads.forEach((resolveHead) => resolveHead())
  const results = await settled
  expect(results.map((result) => result.status === 'rejected' && String(result.reason))).toEqual(
    Array(4).fill('Error: glab: HTTP 404')
  )
  await expect(acquire()).resolves.toBeUndefined()
  release()
})
