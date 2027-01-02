import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as glabExecution from '../git/command-runner/hosted-cli/glab-exec-file'
import { withLinkedIssueDraftContext } from '#shared/source-control/ai/recipes/source-control-ai-action-variables'
import type { CommitMessageDraftContext } from '#shared/source-control/ai/generation/commit-message-generation'
import {
  buildPullRequestFieldsPrompt,
  type PullRequestDraftContext
} from '#shared/source-control/ai/generation/pull-request-generation'
import {
  generateCommitMessage,
  generatePullRequestFields
} from '../text-generation/requests/source-control-text-generation-requests'
import {
  loadPullRequestLinkedIssue,
  resolveSourceControlAiSameRepoLinkedIssue
} from './pull-request-linked-issue'

let checkout: string

beforeEach(() => {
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
  const mention = async (url?: string) => {
    const linkedIssueDetails = await loadPullRequestLinkedIssue({
      meta: {
        linkedGitLabIssue: 12,
        linkedItems: [{ provider: 'gitlab', type: 'issue', number: 12, url }]
      },
      provider: 'gitlab',
      repoPath: checkout
    })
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
})

it('omits {linkedIssue} in commit and PR templates for cross-repo or port-mismatched GitHub issues', async () => {
  const dirs: string[] = []
  const makeCheckout = (originUrl: string): string => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-sc-ai-linked-issue-'))
    dirs.push(dir)
    execFileSync('git', ['-C', dir, 'init', '-q'])
    execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', originUrl])
    return dir
  }
  try {
    const repoBDir = makeCheckout('https://github.com/acme/repo-b.git')
    const crossRepoIssue = await resolveSourceControlAiSameRepoLinkedIssue({
      meta: {
        linkedIssue: 42,
        linkedWorkItem: {
          provider: 'github',
          type: 'issue',
          number: 42,
          title: 'Issue in repo A',
          url: 'https://github.com/acme/repo-a/issues/42',
          repoId: 'repo-a'
        }
      },
      repoPath: repoBDir,
      repoId: 'repo-b'
    })
    expect(crossRepoIssue).toBeNull()

    let capturedCommitPrompt = ''
    const baseCommitContext: CommitMessageDraftContext = {
      branch: 'fix-a-42',
      stagedSummary: 'M src/app.ts',
      stagedPatch: '+change'
    }
    await generateCommitMessage({
      context: withLinkedIssueDraftContext(baseCommitContext, crossRepoIssue),
      params: {
        agentId: 'claude',
        model: 'haiku',
        commandInputTemplate: 'Fixes #{linkedIssue}\n{basePrompt}'
      },
      target: {
        kind: 'remote',
        cwd: repoBDir,
        missingBinaryLocation: 'remote host',
        execute: async (plan) => {
          capturedCommitPrompt = plan.stdinPayload ?? ''
          return { exitCode: 0, stdout: 'feat: update app', stderr: '', timedOut: false }
        }
      },
      spawnAgent: () => {
        throw new Error('remote targets never spawn locally')
      }
    })
    expect(capturedCommitPrompt.split('\n')[0]).toBe('Fixes #')

    let capturedPrPrompt = ''
    const basePrContext: PullRequestDraftContext = {
      branch: 'fix-a-42',
      base: 'main',
      branchChangedByPreparation: false,
      currentTitle: '',
      currentBody: '',
      currentDraft: false,
      commitSummary: 'abc1234 feat: update app',
      changeSummary: 'M src/app.ts',
      patch: '+change'
    }
    await generatePullRequestFields({
      context: withLinkedIssueDraftContext(basePrContext, crossRepoIssue),
      params: {
        agentId: 'claude',
        model: 'haiku',
        commandInputTemplate: 'Fixes #{linkedIssue}\n{basePrompt}'
      },
      target: {
        kind: 'remote',
        cwd: repoBDir,
        missingBinaryLocation: 'remote host',
        execute: async (plan) => {
          capturedPrPrompt = plan.stdinPayload ?? ''
          return {
            exitCode: 0,
            stdout: JSON.stringify({ title: 'Update app', body: 'Details' }),
            stderr: '',
            timedOut: false
          }
        }
      },
      spawnAgent: () => {
        throw new Error('remote targets never spawn locally')
      }
    })
    expect(capturedPrPrompt.split('\n')[0]).toBe('Fixes #')

    const repoADir = makeCheckout('https://github.com/acme/repo-a.git')
    const sameRepoIssue = await resolveSourceControlAiSameRepoLinkedIssue({
      meta: {
        linkedIssue: 42,
        linkedWorkItem: {
          provider: 'github',
          type: 'issue',
          number: 42,
          title: 'Issue in repo A',
          url: 'https://github.com/acme/repo-a/issues/42',
          repoId: 'repo-a'
        }
      },
      repoPath: repoADir,
      repoId: 'repo-a'
    })
    expect(sameRepoIssue).toBe(42)

    let sameRepoCommitPrompt = ''
    await generateCommitMessage({
      context: withLinkedIssueDraftContext(baseCommitContext, sameRepoIssue),
      params: {
        agentId: 'claude',
        model: 'haiku',
        commandInputTemplate: 'Fixes #{linkedIssue}\n{basePrompt}'
      },
      target: {
        kind: 'remote',
        cwd: repoADir,
        missingBinaryLocation: 'remote host',
        execute: async (plan) => {
          sameRepoCommitPrompt = plan.stdinPayload ?? ''
          return { exitCode: 0, stdout: 'fix: resolve issue 42', stderr: '', timedOut: false }
        }
      },
      spawnAgent: () => {
        throw new Error('remote targets never spawn locally')
      }
    })
    expect(sameRepoCommitPrompt.split('\n')[0]).toBe('Fixes #42')

    expect(
      await resolveSourceControlAiSameRepoLinkedIssue({
        meta: { linkedIssue: 19 },
        repoPath: repoADir,
        repoId: 'repo-a'
      })
    ).toBe(19)

    const ghe9443Dir = makeCheckout('https://ghe.example.com:9443/acme/app.git')
    expect(
      await resolveSourceControlAiSameRepoLinkedIssue({
        meta: {
          linkedIssue: 42,
          linkedWorkItem: {
            provider: 'github',
            type: 'issue',
            number: 42,
            title: 'GHES 8443 issue',
            url: 'https://ghe.example.com:8443/acme/app/issues/42'
          }
        },
        repoPath: ghe9443Dir,
        repoId: 'repo-ghe-9443'
      })
    ).toBeNull()

    const ghe8443Dir = makeCheckout('https://ghe.example.com:8443/acme/app.git')
    expect(
      await resolveSourceControlAiSameRepoLinkedIssue({
        meta: {
          linkedIssue: 42,
          linkedWorkItem: {
            provider: 'github',
            type: 'issue',
            number: 42,
            title: 'GHES 8443 issue',
            url: 'https://ghe.example.com:8443/acme/app/issues/42'
          }
        },
        repoPath: ghe8443Dir,
        repoId: 'repo-ghe-8443'
      })
    ).toBe(42)
  } finally {
    for (const dir of dirs) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})
