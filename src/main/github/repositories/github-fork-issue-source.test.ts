import { execFile } from 'node:child_process'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import { removeTree } from '../../../shared/file-write/windows-transient-lock-removal'
import * as gitExecution from '../../git/command-runner/git-exec-file'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { getGitHubRepoConnectionId } from '../../ipc/source-control/github-repo-routing'
import { RuntimeHostedReviewCommands } from '../../runtime/integrations/reviews/runtime-hosted-review-commands'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { RuntimeGitHubIssueCommentCommands } from '../../runtime/integrations/github/runtime-github-issue-comment-commands'
import { RuntimeGitHubRepositoryQueryCommands } from '../../runtime/integrations/github/runtime-github-repository-query-commands'
import { probeRepoUpstream } from '../client/fetch/repo-slug-upstream'
import { listWorkItems } from '../client/list/list-work-items'
import { resolveGitHubWorkItemLinkRepository } from './github-work-item-link-repository'

vi.mock(import('../../git/command-runner/hosted-cli/gh-exec-file'), async (original) => ({
  ...(await original()),
  ghExecFileAsync: vi.fn()
}))

installRealWorkerThreadChildProcesses()

it('keeps both issue sources for a renamed fork and follows changes to its Git remotes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-fork-issues-'))
  const git = (...args: string[]) => promisify(execFile)('git', args, { cwd: dir })
  const origin = { owner: 'openaustralia', repo: 'righttoknow', host: 'github.com' }
  const parent = { owner: 'mysociety', repo: 'alavetelitheme', host: 'github.com' }
  const plain = { owner: 'other', repo: 'project', host: 'github.com' }
  vi.mocked(ghExecFileAsync).mockImplementation(async (args) => {
    if (args[0] === 'repo' && args[1] === 'view') {
      const fork = args[2] === 'github.com/openaustralia/righttoknow'
      return {
        stdout: JSON.stringify({
          isFork: fork,
          parent: fork ? { owner: { login: 'mysociety' }, name: 'alavetelitheme' } : null
        }),
        stderr: ''
      }
    }
    if (args.some((arg) => arg.startsWith('search/issues?'))) {
      return { stdout: '[]', stderr: '' }
    }
    throw new Error('Unsupported GitHub lookup')
  })
  const list = (preference?: 'upstream' | 'origin') =>
    listWorkItems(dir, 10, 'is:issue', 1, preference)

  try {
    await git('init', '-q')
    await git('remote', 'add', 'origin', 'https://github.com/openaustralia/righttoknow.git')
    for (const [preference, selected] of [
      [undefined, parent],
      ['upstream', parent],
      ['origin', origin]
    ] as const) {
      const result = await list(preference)
      expect(result.issueSourceFellBack).toBeUndefined()
      expect(result.sources).toEqual({
        issues: selected,
        prs: selected,
        originCandidate: origin,
        upstreamCandidate: parent
      })
    }
    expect(await resolveGitHubWorkItemLinkRepository(dir, parent, {})).toEqual(parent)
    expect(await resolveGitHubWorkItemLinkRepository(dir, plain, {})).toBeNull()

    await git('remote', 'add', 'upstream', 'https://github.com/other/project.git')
    expect((await list()).sources.upstreamCandidate).toEqual(plain)
    await git('remote', 'set-url', 'upstream', 'https://gitlab.com/other/project.git')
    expect((await list()).sources).toMatchObject({ issues: origin, upstreamCandidate: null })
    expect((await probeRepoUpstream(dir)).upstream).toBeNull()
    await git('remote', 'remove', 'upstream')
    await git('remote', 'set-url', 'origin', 'https://github.com/other/project.git')
    expect(await list('upstream')).toMatchObject({
      sources: { issues: plain, upstreamCandidate: null },
      issueSourceFellBack: true
    })
  } finally {
    await removeTree(dir)
  }
})

it('keeps edits and comments on the selected issue after the fork-parent cache expires', async () => {
  const path = await mkdtemp(join(tmpdir(), 'orca-issue-mutations-'))
  const repo: Repo = { id: 'project', path, displayName: 'Project', badgeColor: '', addedAt: 0 }
  const runtime = new RuntimeGitHubIssueCommentCommands({
    resolveRepo: async () => repo,
    resolveTarget: async () => ({ repo, repoPath: path }),
    getLocalGitArgs: () => []
  })
  const issues = new Map<string, { body: string; comments: string[] }>([
    ['repos/fork/project/issues/22', { body: 'fork issue 22', comments: [] }],
    ['repos/parent/project/issues/22', { body: 'parent issue 22', comments: [] }]
  ])
  let parentAvailable = true
  vi.mocked(ghExecFileAsync).mockImplementation(async (args, options) => {
    if (args[0] === 'repo') {
      if (!parentAvailable) {
        throw new Error('GitHub parent unavailable')
      }
      return {
        stdout: JSON.stringify({
          isFork: true,
          parent: { owner: { login: 'parent' }, name: 'project' }
        }),
        stderr: ''
      }
    }
    if (args.some((arg) => arg.startsWith('search/issues?'))) {
      return { stdout: '[]', stderr: '' }
    }
    const endpoint = args.find((arg) => arg.startsWith('repos/'))
    const issue = endpoint && issues.get(endpoint.replace(/\/comments$/, ''))
    if (!issue || typeof options?.stdin !== 'string') {
      throw new Error('Unexpected GitHub operation')
    }
    const { body }: { body: string } = JSON.parse(options.stdin)
    if (endpoint?.endsWith('/comments')) {
      issue.comments.push(body)
    } else {
      issue.body = body
    }
    return { stdout: JSON.stringify({ id: 1, body }), stderr: '' }
  })
  try {
    await promisify(execFile)('git', ['-C', path, 'init', '-q'])
    await promisify(execFile)('git', [
      '-C',
      path,
      'remote',
      'add',
      'origin',
      'git@github.com:fork/project.git'
    ])
    const queries = new RuntimeGitHubRepositoryQueryCommands({
      resolveRepo: async () => repo,
      getLocalGitArgs: () => []
    })
    const parent = (await queries.listRepoWorkItems(repo.id, 1, 'is:issue')).sources.issues
    expect(parent).toEqual({ owner: 'parent', repo: 'project', host: 'github.com' })
    parentAvailable = false
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 6 * 60_000)
    expect(await runtime.updateRepoIssue(repo.id, 22, { body: 'unbound edit' })).toMatchObject({
      ok: false
    })
    expect(await runtime.addRepoIssueComment(repo.id, 22, 'unbound comment')).toMatchObject({
      ok: false
    })
    expect(
      await runtime.updateRepoIssue(repo.id, 22, { body: 'edited' }, parent ?? undefined)
    ).toMatchObject({ ok: true })
    expect(await runtime.addRepoIssueComment(repo.id, 22, 'reply', parent)).toMatchObject({
      ok: true
    })
    expect(issues.get('repos/parent/project/issues/22')).toEqual({
      body: 'edited',
      comments: ['reply']
    })
    expect(issues.get('repos/fork/project/issues/22')).toEqual({
      body: 'fork issue 22',
      comments: []
    })
  } finally {
    vi.useRealTimers()
    await removeTree(path)
  }
})

it('discovers the fork on its owning server and refuses same-path unserved SSH targets', async () => {
  const path = await mkdtemp(join(tmpdir(), 'orca-ssh-issue-source-'))
  const git = (...args: string[]) => promisify(execFile)('git', args, { cwd: path })
  const realGit = gitExecution.gitExecFileAsync
  const listing = vi
    .spyOn(gitExecution, 'gitExecFileAsync')
    .mockImplementation((args, options) =>
      args.length === 1 && args[0] === 'remote' && options?.cwd === path
        ? Promise.reject(new Error('Remote names unavailable'))
        : realGit(args, options)
    )
  try {
    await git('init', '-q')
    await git('remote', 'add', 'origin', 'git@github.com:server/project.git')
    vi.mocked(ghExecFileAsync).mockImplementation(async (args) => {
      if (args[0] === 'repo' && args[2] === 'github.com/server/project') {
        return {
          stdout: JSON.stringify({
            isFork: true,
            parent: { owner: { login: 'org' }, name: 'project' }
          }),
          stderr: ''
        }
      }
      if (args.some((arg) => arg.startsWith('search/issues?'))) {
        return { stdout: '[]', stderr: '' }
      }
      throw new Error('Unexpected GitHub lookup')
    })
    const repo: Repo = { id: 'project', path, displayName: 'Project', badgeColor: '', addedAt: 0 }
    const queries = new RuntimeGitHubRepositoryQueryCommands({
      resolveRepo: async () => repo,
      getLocalGitArgs: () => []
    })
    const parent = { owner: 'org', repo: 'project', host: 'github.com' }
    expect(await queries.getRepoIssueSource(repo.id, 'upstream')).toEqual(parent)
    expect((await queries.listRepoWorkItems(repo.id, 1, 'is:issue')).sources.issues).toEqual(parent)
    for (const host of [
      { executionHostId: 'ssh:build' },
      { executionHostId: 'runtime:server', connectionId: 'build' }
    ] as const) {
      const remote = { ...repo, ...host }
      const metadata = new RuntimeHostedReviewCommands({
        resolveRepo: async () => remote,
        getExecutionOptions: () => undefined,
        resolveTarget: vi.fn(),
        recordCreated: vi.fn()
      })
      await expect(
        listWorkItems(path, 1, 'is:issue', 1, 'auto', getGitHubRepoConnectionId(remote))
      ).rejects.toThrow('GitHub work items require a GitHub remote for SSH repositories')
      expect(await metadata.getRepoSlug(repo.id)).toBeNull()
      expect(await metadata.getRepoUpstream(repo.id)).toBeNull()
    }
  } finally {
    listing.mockRestore()
    await removeTree(path)
  }
})
