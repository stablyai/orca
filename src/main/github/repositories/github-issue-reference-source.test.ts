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
import { resolveIssueGitHubApiRepositorySource } from './github-api-repository'

it('uses the configured issue namespace and leaves it unresolved when upstream cannot be read', async () => {
  const checkout = mkdtempSync(join(tmpdir(), 'orca-issue-reference-'))
  const forkMetadata = vi
    .spyOn(ghExecution, 'ghExecFileAsync')
    .mockResolvedValue({ stdout: '{"isFork":false}', stderr: '' })
  try {
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', checkout, ...args], { stdio: 'pipe' })
    const link = async (preference: IssueSourcePreference = 'auto') => {
      const { source } = await resolveIssueGitHubApiRepositorySource(
        checkout,
        preference,
        null,
        {},
        { requireVerifiedProbe: true }
      )
      const tree = {
        type: 'root',
        children: [{ type: 'text', value: 'See #42 and example/project#12.' }]
      }
      linkGitHubReferences(tree, githubReferenceRepo(source && githubRepoIdentityKey(source)))
      return tree.children.flatMap((node) => ('url' in node ? [node.url] : []))
    }

    git('init')
    git('remote', 'add', 'origin', 'https://github.com/example-team/checklist-fork.git')
    expect(await link()).toEqual([
      'https://github.com/example-team/checklist-fork/issues/42',
      'https://github.com/example/project/issues/12'
    ])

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
      await expect(link()).rejects.toThrow('EIO reading upstream')
    } finally {
      failedRead.mockRestore()
    }

    expect((await link())[0]).toBe('https://github.com/example-org/checklist/issues/42')
    expect((await link('origin'))[0]).toBe(
      'https://github.com/example-team/checklist-fork/issues/42'
    )
  } finally {
    forkMetadata.mockRestore()
    rmSync(checkout, { recursive: true, force: true })
  }
})
