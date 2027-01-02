import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as gitExecution from '../git/command-runner/git-exec-file'
import * as glabExecution from '../git/command-runner/hosted-cli/glab-exec-file'
import { _resetKnownHostsCache } from '../gitlab/projects/gitlab-known-host-probe'
import { buildPullRequestFieldsPrompt } from '../../shared/source-control/ai/generation/pull-request-generation'
import {
  linkedIssueNumberForTemplate,
  loadPullRequestLinkedIssue
} from './pull-request-linked-issue'

let checkout: string

beforeEach(() => {
  _resetKnownHostsCache()
  checkout = mkdtempSync(join(tmpdir(), 'orca-mr-linked-issue-'))
  const git = (...args: string[]) => execFileSync('git', ['-C', checkout, ...args])
  git('init', '-q')
  git('remote', 'add', 'origin', 'git@gitlab.com:me/old-fork.git')
  git('remote', 'add', 'upstream', 'git@gitlab.com:group/sub/app.git')
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(checkout, { recursive: true, force: true })
})

it('names the linked GitLab issue so that a merge request cannot close another one', async () => {
  vi.spyOn(glabExecution, 'glabExecFileAsync').mockImplementation(async (args) => {
    const [, path, number] = /^projects\/(.+)\/issues\/(\d+)$/.exec(args.at(-1) ?? '') ?? []
    if (!path) {
      return { stdout: 'gitlab.com\n  ✓ Logged in to gitlab.com as example', stderr: '' }
    }
    // GitLab answers for a renamed project with its current name.
    const project = decodeURIComponent(path).replace('old-fork', 'fork')
    const issue = {
      iid: Number(number),
      title: `Title of ${project}`,
      description: `Body of ${project}`,
      state: 'opened',
      web_url: `https://gitlab.com/${project}/-/work_items/${number}`
    }
    return { stdout: JSON.stringify(issue), stderr: '' }
  })
  const requestFor = (url?: string) => ({
    meta: {
      linkedGitLabIssue: 12,
      linkedItems: [{ provider: 'gitlab' as const, type: 'issue' as const, number: 12, url }]
    },
    provider: 'gitlab' as const,
    repoPath: checkout
  })
  const mention = async (url?: string) => {
    const linkedIssueDetails = await loadPullRequestLinkedIssue(requestFor(url))
    const prompt = buildPullRequestFieldsPrompt(
      {
        branch: 'topic',
        base: 'main',
        branchChangedByPreparation: false,
        currentTitle: '',
        currentBody: '',
        currentDraft: false,
        commitSummary: '',
        changeSummary: '',
        patch: '',
        provider: 'gitlab',
        linkedIssueDetails
      },
      ''
    )
    return [linkedIssueDetails?.description, /`(Closes .+?)`/.exec(prompt)?.[1]]
  }

  // Orca opens the merge request in origin's project, so only its own issue is a bare `#12`.
  expect(await mention('https://gitlab.com/me/fork/-/issues/12')).toEqual([
    'Body of me/fork',
    'Closes #12'
  ])
  const upstreamIssue = ['Body of group/sub/app', 'Closes group/sub/app#12']
  expect(await mention('https://gitlab.com/group/sub/app/-/work_items/12')).toEqual(upstreamIssue)
  expect(await mention()).toEqual(upstreamIssue)
  expect(await mention('https://gitlab.com/group/planning/-/issues/12')).toEqual([
    undefined,
    undefined
  ])

  const templateNumber = (project: string) =>
    linkedIssueNumberForTemplate(
      'Fixes #{linkedIssue}',
      requestFor(`https://gitlab.com/${project}/-/issues/12`)
    )
  expect(await templateNumber('me/fork')).toBe(12)
  expect(await templateNumber('group/planning')).toBeNull()
})

it('leaves {linkedIssue} empty unless a bare number means the linked GitLab issue', async () => {
  vi.spyOn(glabExecution, 'glabExecFileAsync').mockRejectedValue(new Error('glab is not installed'))
  const numberFor = (url?: string) =>
    linkedIssueNumberForTemplate('Fixes #{linkedIssue}', {
      meta: {
        linkedGitLabIssue: 12,
        linkedItems: [{ provider: 'gitlab', type: 'issue', number: 12, url }]
      },
      repoPath: checkout
    })

  expect(await numberFor('https://gitlab.com/me/old-fork/-/issues/12')).toBe(12)
  expect(await numberFor('https://gitlab.com/group/planning/-/issues/12')).toBeNull()
  // The checkout is a fork, so the upstream issue is not `#12` in a merge request of origin.
  expect(await numberFor('https://gitlab.com/group/sub/app/-/issues/12')).toBeNull()
  expect(await numberFor()).toBeNull()

  const git = (...args: string[]) => execFileSync('git', ['-C', checkout, ...args])
  git('remote', 'remove', 'upstream')
  expect(await numberFor()).toBe(12)
  // GitLab before 13 omits /-/, so this link names a project that cannot be compared with origin.
  expect(await numberFor('https://gitlab.com/group/planning/issues/12')).toBeNull()
  git('remote', 'set-url', 'origin', 'git@git.acme.dev:team/app.git')
  expect(await numberFor('https://git.acme.dev:8443/team/app/-/issues/12')).toBe(12)
  expect(await numberFor('https://git.acme.dev:8443/team/planning/-/issues/12')).toBeNull()
  git('remote', 'set-url', 'origin', 'https://git.acme.dev:8443/team/app.git')
  expect(await numberFor('https://git.acme.dev:8443/team/app/-/issues/12')).toBe(12)
  expect(await numberFor('https://git.acme.dev:9443/team/app/-/issues/12')).toBeNull()
})

it('leaves {linkedIssue} empty while the upstream project cannot be read', async () => {
  const git = (...args: string[]) => execFileSync('git', ['-C', checkout, ...args])
  git('remote', 'set-url', 'upstream', 'git@ssh.acme.dev:group/app.git')
  let failure = '502 Bad Gateway'
  // Two GitLab servers share the SSH host, so only reading the project tells which one it is on.
  const servers = ['one.acme.dev', 'two.acme.dev']
  vi.spyOn(glabExecution, 'glabExecFileAsync').mockImplementation(async (args) => {
    if (args[0] !== 'auth') {
      throw new Error(failure)
    }
    if (args.includes('ssh.acme.dev')) {
      throw new Error('ssh.acme.dev has not been authenticated with glab')
    }
    const stdout = servers
      .map((host) => `${host}\n  ✓ Logged in to ${host} as example\n  ✓ SSH Host: ssh.acme.dev`)
      .join('\n')
    return { stdout, stderr: '' }
  })
  const number = () =>
    linkedIssueNumberForTemplate('Fixes #{linkedIssue}', {
      meta: { linkedGitLabIssue: 12 },
      repoPath: checkout
    })

  expect(await number()).toBeNull()
  // Once both servers answer that they do not have it, upstream is not a GitLab project.
  _resetKnownHostsCache()
  failure = '404 Project Not Found'
  expect(await number()).toBe(12)

  // With one server the lookup only guesses its project, which here looks like origin's.
  _resetKnownHostsCache()
  failure = '502 Bad Gateway'
  servers.pop()
  git('remote', 'set-url', 'origin', 'https://one.acme.dev/group/app.git')
  expect(await number()).toBeNull()
})

it('leaves {linkedIssue} empty when reading the upstream remote times out', async () => {
  vi.spyOn(glabExecution, 'glabExecFileAsync').mockRejectedValue(new Error('glab is not installed'))
  const runGit = gitExecution.gitExecFileAsync
  const upstreamRead = vi
    .spyOn(gitExecution, 'gitExecFileAsync')
    .mockImplementation(async (args, options) => {
      if (args.includes('upstream')) {
        throw new Error('git timed out')
      }
      return runGit(args, options)
    })

  expect(
    await linkedIssueNumberForTemplate('Fixes #{linkedIssue}', {
      meta: { linkedGitLabIssue: 12 },
      repoPath: checkout
    })
  ).toBeNull()
  expect(upstreamRead.mock.calls.some(([args]) => args.includes('upstream'))).toBe(true)
})

it('does not ask GitLab about the linked issue when the template has no {linkedIssue}', async () => {
  const glab = vi
    .spyOn(glabExecution, 'glabExecFileAsync')
    .mockRejectedValue(new Error('glab is not installed'))
  const request = { meta: { linkedGitLabIssue: 12 }, repoPath: checkout }

  expect(await linkedIssueNumberForTemplate(undefined, request)).toBeNull()
  expect(await linkedIssueNumberForTemplate('{basePrompt}', request)).toBeNull()
  expect(glab).not.toHaveBeenCalled()
})
