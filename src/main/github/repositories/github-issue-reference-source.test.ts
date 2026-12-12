import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  githubReferenceRepo,
  linkGitHubReferences
} from '../../../shared/github/markdown/github-reference-links'
import { githubRepoIdentityKey } from '../../../shared/github/repositories/repository-identity-key'
import type { IssueSourcePreference } from '../../../shared/repository/repo-types'
import * as ghExecution from '../../git/command-runner/hosted-cli/gh-exec-file'
import * as gitExecution from '../../git/command-runner/git-exec-file'
import { RuntimeGitHubRepositoryQueryCommands } from '../../runtime/integrations/github/runtime-github-repository-query-commands'
import { getIssue } from '../issues/issues'
import { getGitHubIssueLinkMetadata } from '../workspace-links/github-issue-link-metadata'

it('uses the configured issue namespace and leaves it unresolved when upstream cannot be read', async () => {
  const checkout = mkdtempSync(join(tmpdir(), 'orca-issue-reference-'))
  const github = vi.spyOn(ghExecution, 'ghExecFileAsync').mockImplementation(async (args) => {
    const issue = {
      number: 42,
      title: 'Fork issue',
      url: 'https://github.com/example-team/checklist-fork/issues/42'
    }
    if (args[0] === 'repo') {
      return {
        stdout: '{"isFork":true,"parent":{"owner":{"login":"example-org"},"name":"checklist"}}',
        stderr: ''
      }
    }
    if (args.includes('owner=example-team')) {
      return { stdout: JSON.stringify({ data: { repository: { issue } } }), stderr: '' }
    }
    if (args.includes('repos/example-team/checklist-fork/issues/42')) {
      return { stdout: `HTTP/1.1 200 OK\r\n\r\n${JSON.stringify(issue)}`, stderr: '' }
    }
    throw new Error('Unexpected GitHub request')
  })
  try {
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', checkout, ...args], { stdio: 'pipe' })
    const queries = new RuntimeGitHubRepositoryQueryCommands({
      resolveRepo: async () => ({
        id: 'repo',
        path: checkout,
        displayName: 'Repo',
        badgeColor: '',
        addedAt: 0
      }),
      getLocalGitArgs: () => []
    })
    const link = async (preference: IssueSourcePreference = 'auto') => {
      const source = await queries.getRepoIssueSource('repo', preference)
      const tree = {
        type: 'root',
        children: [{ type: 'text', value: 'See #42 and example/project#12.' }]
      }
      linkGitHubReferences(tree, githubReferenceRepo(source && githubRepoIdentityKey(source)))
      return tree.children.flatMap((node) => ('url' in node ? [node.url] : []))
    }

    git('init')
    git('remote', 'add', 'origin', 'https://github.com/example-team/checklist-fork.git')
    expect
      .soft(await link())
      .toEqual([
        'https://github.com/example-team/checklist-fork/issues/42',
        'https://github.com/example/project/issues/12'
      ])

    expect((await link('upstream'))[0]).toBe('https://github.com/example-org/checklist/issues/42')
    expect((await getIssue(checkout, 42))?.title).toBe('Fork issue')
    expect((await getGitHubIssueLinkMetadata(checkout, 42))?.title).toBe('Fork issue')

    git('remote', 'add', 'upstream', 'https://github.com/example-org/checklist.git')
    const realGit = gitExecution.gitExecFileAsync
    const failedRead = vi
      .spyOn(gitExecution, 'gitExecFileAsync')
      .mockImplementation((args, options) =>
        args.join(' ') === 'remote get-url upstream' && options?.cwd === checkout
          ? Promise.reject(new Error('EIO reading upstream'))
          : realGit(args, options)
      )
    try {
      expect.soft(await getIssue(checkout, 42)).toBeNull()
      expect.soft(await getGitHubIssueLinkMetadata(checkout, 42)).toBeNull()
      await expect(link()).rejects.toThrow('EIO reading upstream')
    } finally {
      failedRead.mockRestore()
    }

    expect((await link())[0]).toBe('https://github.com/example-org/checklist/issues/42')
    expect((await link('origin'))[0]).toBe(
      'https://github.com/example-team/checklist-fork/issues/42'
    )
  } finally {
    github.mockRestore()
    rmSync(checkout, { recursive: true, force: true })
  }
})
