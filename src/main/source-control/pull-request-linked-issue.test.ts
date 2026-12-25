import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { WorkspaceLinkedItem } from '../../shared/worktree/types'
import * as ghExecution from '../git/command-runner/hosted-cli/gh-exec-file'
import { loadPullRequestLinkedIssue } from './pull-request-linked-issue'

let checkout: string

function linkedTo(repository: string): WorkspaceLinkedItem {
  return {
    provider: 'github',
    type: 'issue',
    number: 12,
    title: `Saved title of ${repository}#12`,
    url: `https://github.com/${repository}/issues/12`
  }
}

beforeEach(() => {
  checkout = mkdtempSync(join(tmpdir(), 'orca-pr-linked-issue-'))
  const git = (...args: string[]) => execFileSync('git', ['-C', checkout, ...args])
  git('init', '-q')
  git('remote', 'add', 'origin', 'https://github.com/example-team/old-fork.git')
  git('remote', 'add', 'upstream', 'https://github.com/example-org/checklist.git')
  // Every repository has its own #12, so the returned text shows which one was read.
  vi.spyOn(ghExecution, 'ghExecFileAsync').mockImplementation(async (args) => {
    const [, requested, number] =
      /repos\/([^/]+\/[^/]+)\/issues\/(\d+)$/.exec(
        args.find((arg) => arg.startsWith('repos/')) ?? ''
      ) ?? []
    // GitHub answers for a renamed repository with its current name.
    const repository = requested
      ?.replace('old-fork', 'checklist-fork')
      .replace('old-name', 'checklist')
    const issue = {
      number: Number(number),
      title: `${repository}#${number}`,
      body: `Body of ${repository}#${number}`,
      state: 'open',
      html_url: `https://github.com/${repository}/issues/${number}`,
      labels: []
    }
    return { stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify(issue)}`, stderr: '' }
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(checkout, { recursive: true, force: true })
})

it('describes the issue the workspace is linked to, not the same number in another repository', async () => {
  const load = async (meta: Parameters<typeof loadPullRequestLinkedIssue>[0]['meta']) => {
    const issue = await loadPullRequestLinkedIssue({ meta, provider: 'github', repoPath: checkout })
    return [issue?.title, issue?.description]
  }
  const fork = linkedTo('example-team/checklist-fork')
  const forkIssue = ['example-team/checklist-fork#12', 'Body of example-team/checklist-fork#12']
  const upstreamIssue = ['example-org/checklist#12', 'Body of example-org/checklist#12']

  expect(await load({ linkedIssue: 12, linkedWorkItem: fork })).toEqual(forkIssue)
  // A Linear task can be the workspace's main link while the GitHub issue is an attachment.
  const linear: WorkspaceLinkedItem = {
    provider: 'linear',
    type: 'issue',
    number: 7,
    title: 'Linear task',
    url: 'https://linear.app/example/issue/EX-7'
  }
  expect(await load({ linkedIssue: 12, linkedWorkItem: linear, linkedItems: [fork] })).toEqual(
    forkIssue
  )
  // `origin` above has the fork's old name. A link can also be older than its repository's rename.
  expect(await load({ linkedIssue: 12, linkedWorkItem: linkedTo('example-org/old-name') })).toEqual(
    upstreamIssue
  )
  // The prompt feeds a PR others can read, so an issue from outside the checkout's remotes stays out.
  expect(await load({ linkedIssue: 12, linkedWorkItem: linkedTo('example-org/private') })).toEqual([
    undefined,
    undefined
  ])
  // Without a saved link, the upstream issue is still the one read.
  expect(await load({ linkedIssue: 12 })).toEqual(upstreamIssue)
})
