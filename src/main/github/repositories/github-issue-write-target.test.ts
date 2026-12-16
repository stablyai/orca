import { execFile } from 'node:child_process'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it, vi } from 'vitest'
import { removeTree } from '../../../shared/file-write/windows-transient-lock-removal'
import type { Repo } from '../../../shared/repository/repo-types'
import type { GitHubAttachmentTarget } from '../../../shared/rpc-contract/github/github-attachment-params'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { RuntimeGitHubIssueCommentCommands } from '../../runtime/integrations/github/runtime-github-issue-comment-commands'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { getWorkItemWithRepository } from '../client/fetch/get-work-item'

vi.mock(import('../../git/command-runner/hosted-cli/gh-exec-file'), async (original) => ({
  ...(await original()),
  ghExecFileAsync: vi.fn()
}))

installRealWorkerThreadChildProcesses()

it('keeps creation, attachment bytes and issue selection in the verified namespace', async () => {
  const path = await mkdtemp(join(tmpdir(), 'orca-issue-target-'))
  const git = (...args: string[]) => promisify(execFile)('git', args, { cwd: path })
  const repo: Repo = { id: 'project', path, displayName: 'Project', badgeColor: '', addedAt: 0 }
  const runtime = new RuntimeGitHubIssueCommentCommands({
    resolveRepo: async () => repo,
    resolveTarget: async () => ({ repo, repoPath: path }),
    getLocalGitArgs: () => []
  })
  const parent = { owner: 'parent', repo: 'assets', host: 'github.com' }
  const issueTarget = { kind: 'repo', repo: repo.id, source: 'issue' } as const
  const create = () => runtime.createRepoIssue(repo.id, 'Title', 'body')
  const upload = (target: GitHubAttachmentTarget = issueTarget) =>
    runtime.uploadGitHubAttachment(
      { target, fileName: 'photo.png', contentType: 'image/png' },
      Buffer.from('image bytes')
    )
  let metadata: 'fork' | 'unavailable' | 'standalone' = 'fork'
  const writes: string[] = []
  vi.mocked(ghExecFileAsync).mockImplementation(async (args, options) => {
    const result = (data: unknown) => ({ stdout: JSON.stringify(data), stderr: '' })
    if (args[0] === 'repo') {
      if (metadata === 'unavailable') {
        throw new Error('Unavailable')
      }
      return result({
        isFork: metadata === 'fork',
        parent: metadata === 'fork' ? { owner: { login: 'parent' }, name: 'assets' } : null
      })
    }
    const resource = args.find((arg) => arg.startsWith('repos/'))
    if (resource === 'repos/fork/assets' || resource === 'repos/parent/assets') {
      return result({ id: resource === 'repos/fork/assets' ? 101 : 202 })
    }
    if (resource?.endsWith('/issues/22')) {
      return result({ number: 22, title: resource, state: 'open' })
    }
    if (resource?.endsWith('/issues') && args.includes('POST')) {
      writes.push(resource)
      return result({ number: 23, html_url: `https://github.com/${resource.slice(6)}/23` })
    }
    const asset = args.find((arg) => arg.startsWith('https://uploads.github.com/'))
    if (asset && Buffer.isBuffer(options?.stdin)) {
      writes.push(
        `${new URL(asset).searchParams.get('repository_id')}: ${options.stdin.toString()}`
      )
      return result({ url: 'https://github.com/user-attachments/assets/photo' })
    }
    throw new Error('Unexpected GitHub request')
  })
  try {
    await git('init', '-q')
    await git('remote', 'add', 'origin', 'https://github.com/fork/assets.git')
    expect(await create()).toMatchObject({ ok: true })
    await upload()
    expect(writes.splice(0)).toEqual(['repos/parent/assets/issues', '202: image bytes'])
    expect(await getWorkItemWithRepository(path, 22)).toMatchObject({
      item: { title: 'repos/parent/assets/issues/22' },
      repository: parent
    })

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 6 * 60_000)
    metadata = 'unavailable'
    for (const preference of ['auto', 'upstream'] as const) {
      repo.issueSourcePreference = preference
      expect.soft(await create()).toMatchObject({ ok: false })
      await expect.soft(upload()).rejects.toThrow('could not find this repository')
    }
    for (const type of ['issue', undefined] as const) {
      expect.soft(await getWorkItemWithRepository(path, 22, type)).toEqual({
        item: null,
        repository: null
      })
    }
    expect.soft(writes.splice(0)).toEqual([])

    await upload({ ...issueTarget, ownerRepo: parent })
    await upload({ ...issueTarget, source: 'origin' })
    repo.issueSourcePreference = 'origin'
    expect(await create()).toMatchObject({ ok: true })
    await upload()
    expect(writes.splice(0)).toEqual([
      '202: image bytes',
      '101: image bytes',
      'repos/fork/assets/issues',
      '101: image bytes'
    ])

    repo.issueSourcePreference = 'upstream'
    await git('remote', 'add', 'upstream', 'https://github.com/parent/assets.git')
    expect(await create()).toMatchObject({ ok: true })
    await upload()
    expect(writes.splice(0)).toEqual(['repos/parent/assets/issues', '202: image bytes'])

    await git('remote', 'remove', 'upstream')
    metadata = 'standalone'
    repo.issueSourcePreference = 'auto'
    expect(await create()).toMatchObject({ ok: true })
    await upload()
    expect(writes).toEqual(['repos/fork/assets/issues', '101: image bytes'])
  } finally {
    vi.useRealTimers()
    await removeTree(path)
  }
})
