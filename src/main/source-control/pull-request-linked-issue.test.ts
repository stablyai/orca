import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as glabExecution from '../git/command-runner/hosted-cli/glab-exec-file'
import * as githubIssues from '../github/issues/issues'
import * as sshGConfig from '../ssh/config/ssh-g-config-resolution'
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
  vi.spyOn(githubIssues, 'getIssue').mockResolvedValue(null)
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

    // Fork with only an origin remote and confirmed upstream parent metadata preserves parent issue numbers.
    const forkDir = makeCheckout('https://github.com/user/fork.git')
    const forkRepo = {
      id: 'repo-fork',
      gitRemoteIdentity: {
        canonicalKey: 'github.com/user/fork',
        remoteName: 'origin',
        remoteUrl: 'https://github.com/user/fork.git'
      },
      upstream: { owner: 'acme', repo: 'app' }
    }
    expect(
      await resolveSourceControlAiSameRepoLinkedIssue({
        meta: {
          linkedIssue: 42,
          linkedWorkItem: {
            provider: 'github',
            type: 'issue',
            number: 42,
            title: 'Upstream parent issue',
            url: 'https://github.com/acme/app/issues/42'
          }
        },
        repoPath: forkDir,
        repoId: forkRepo.id,
        repo: forkRepo
      })
    ).toBe(42)

    // Unrelated cross-repository issue stays omitted on the same fork.
    expect(
      await resolveSourceControlAiSameRepoLinkedIssue({
        meta: {
          linkedIssue: 42,
          linkedWorkItem: {
            provider: 'github',
            type: 'issue',
            number: 42,
            title: 'Unrelated repo issue',
            url: 'https://github.com/other/repo/issues/42'
          }
        },
        repoPath: forkDir,
        repoId: forkRepo.id,
        repo: forkRepo
      })
    ).toBeNull()

    // Fork on a different GHES HTTPS port still rejects mismatched port parent URLs.
    const gheFork9443Dir = makeCheckout('https://ghe.example.com:9443/user/fork.git')
    const gheFork9443Repo = {
      id: 'repo-ghe-fork-9443',
      gitRemoteIdentity: {
        canonicalKey: 'ghe.example.com/user/fork',
        remoteName: 'origin',
        remoteUrl: 'https://ghe.example.com:9443/user/fork.git'
      },
      upstream: { owner: 'acme', repo: 'app' }
    }
    expect(
      await resolveSourceControlAiSameRepoLinkedIssue({
        meta: {
          linkedIssue: 42,
          linkedWorkItem: {
            provider: 'github',
            type: 'issue',
            number: 42,
            title: 'GHES 8443 parent issue',
            url: 'https://ghe.example.com:8443/acme/app/issues/42'
          }
        },
        repoPath: gheFork9443Dir,
        repoId: gheFork9443Repo.id,
        repo: gheFork9443Repo
      })
    ).toBeNull()
  } finally {
    for (const dir of dirs) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

it('omits {linkedIssue} in commit and PR generation when issue repo A is only an additional remote of project B', async () => {
  vi.spyOn(githubIssues, 'getIssue').mockImplementation(
    async (_repoPath, issueNumber, _connectionId, _localGitOptions, repositoryOverride) =>
      repositoryOverride
        ? {
            number: issueNumber,
            title: `Issue in ${repositoryOverride.owner}/${repositoryOverride.repo}`,
            state: 'open',
            labels: [],
            url: `https://github.com/${repositoryOverride.owner}/${repositoryOverride.repo}/issues/${issueNumber}`
          }
        : null
  )
  const dir = mkdtempSync(join(tmpdir(), 'orca-sc-ai-extra-remote-'))
  try {
    execFileSync('git', ['-C', dir, 'init', '-q'])
    execFileSync('git', [
      '-C',
      dir,
      'remote',
      'add',
      'origin',
      'https://github.com/acme/repo-b.git'
    ])
    execFileSync('git', [
      '-C',
      dir,
      'remote',
      'add',
      'repo-a',
      'https://github.com/acme/repo-a.git'
    ])

    const crossRepoMeta = {
      linkedIssue: 42,
      linkedWorkItem: {
        provider: 'github' as const,
        type: 'issue' as const,
        number: 42,
        title: 'Issue in repo A',
        url: 'https://github.com/acme/repo-a/issues/42',
        repoId: 'repo-a'
      }
    }

    const commitLinkedIssue = await resolveSourceControlAiSameRepoLinkedIssue({
      meta: crossRepoMeta,
      repoPath: dir,
      repoId: 'repo-b'
    })
    expect(commitLinkedIssue).toBeNull()

    let commitPrompt = ''
    const commitContext: CommitMessageDraftContext = {
      branch: 'fix-a-42',
      stagedSummary: 'M src/app.ts',
      stagedPatch: '+change'
    }
    await generateCommitMessage({
      context: withLinkedIssueDraftContext(commitContext, commitLinkedIssue),
      params: {
        agentId: 'claude',
        model: 'haiku',
        commandInputTemplate: 'Fixes #{linkedIssue}\n{basePrompt}'
      },
      target: {
        kind: 'remote',
        cwd: dir,
        missingBinaryLocation: 'remote host',
        execute: async (plan) => {
          commitPrompt = plan.stdinPayload ?? ''
          return { exitCode: 0, stdout: 'feat: update b', stderr: '', timedOut: false }
        }
      },
      spawnAgent: () => {
        throw new Error('remote targets never spawn locally')
      }
    })
    expect(commitPrompt.split('\n')[0]).toBe('Fixes #')

    const prDetails = await loadPullRequestLinkedIssue({
      meta: crossRepoMeta,
      provider: 'github',
      repoPath: dir
    })
    expect(prDetails).toBeNull()
    const prLinkedIssue =
      prDetails?.provider === 'github'
        ? prDetails.number
        : await resolveSourceControlAiSameRepoLinkedIssue({
            meta: crossRepoMeta,
            repoPath: dir,
            repoId: 'repo-b'
          })
    expect(prLinkedIssue).toBeNull()

    let prPrompt = ''
    const prContext: PullRequestDraftContext = {
      branch: 'fix-a-42',
      base: 'main',
      branchChangedByPreparation: false,
      currentTitle: '',
      currentBody: '',
      currentDraft: false,
      commitSummary: 'abc1234 feat: update b',
      changeSummary: 'M src/app.ts',
      patch: '+change'
    }
    await generatePullRequestFields({
      context: withLinkedIssueDraftContext(prContext, prLinkedIssue),
      params: {
        agentId: 'claude',
        model: 'haiku',
        commandInputTemplate: 'Fixes #{linkedIssue}\n{basePrompt}'
      },
      target: {
        kind: 'remote',
        cwd: dir,
        missingBinaryLocation: 'remote host',
        execute: async (plan) => {
          prPrompt = plan.stdinPayload ?? ''
          return {
            exitCode: 0,
            stdout: JSON.stringify({ title: 'Update b', body: 'Details' }),
            stderr: '',
            timedOut: false
          }
        }
      },
      spawnAgent: () => {
        throw new Error('remote targets never spawn locally')
      }
    })
    expect(prPrompt.split('\n')[0]).toBe('Fixes #')

    expect(
      await resolveSourceControlAiSameRepoLinkedIssue({
        meta: {
          linkedIssue: 77,
          linkedWorkItem: {
            provider: 'github',
            type: 'issue',
            number: 77,
            title: 'Issue in repo B',
            url: 'https://github.com/acme/repo-b/issues/77',
            repoId: 'repo-b'
          }
        },
        repoPath: dir,
        repoId: 'repo-b'
      })
    ).toBe(77)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('resolves dotted SSH aliases on origin before matching {linkedIssue} while keeping extra remotes excluded', async () => {
  vi.spyOn(githubIssues, 'getIssue').mockResolvedValue(null)
  vi.spyOn(sshGConfig, 'resolveWithSshG').mockImplementation(async (host) =>
    host === 'github.work' ? sshGConfig.parseSshGOutput('hostname github.com\nport 22\n') : null
  )
  const dirs: string[] = []
  const makeCheckout = (originUrl: string): string => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-sc-ai-ssh-alias-'))
    dirs.push(dir)
    execFileSync('git', ['-C', dir, 'init', '-q'])
    execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', originUrl])
    return dir
  }
  try {
    const aliasDir = makeCheckout('git@github.work:acme/app.git')
    expect(
      await resolveSourceControlAiSameRepoLinkedIssue({
        meta: {
          linkedIssue: 42,
          linkedWorkItem: {
            provider: 'github',
            type: 'issue',
            number: 42,
            title: 'Issue in aliased repo',
            url: 'https://github.com/acme/app/issues/42',
            repoId: 'repo-app'
          }
        },
        repoPath: aliasDir,
        repoId: 'repo-app'
      })
    ).toBe(42)

    // Extra remote using the same SSH alias still stays excluded when origin points to another repo.
    const repoBDir = makeCheckout('git@github.work:acme/repo-b.git')
    execFileSync('git', ['-C', repoBDir, 'remote', 'add', 'other', 'git@github.work:acme/app.git'])
    expect(
      await resolveSourceControlAiSameRepoLinkedIssue({
        meta: {
          linkedIssue: 42,
          linkedWorkItem: {
            provider: 'github',
            type: 'issue',
            number: 42,
            title: 'Issue in extra remote repo',
            url: 'https://github.com/acme/app/issues/42',
            repoId: 'repo-app'
          }
        },
        repoPath: repoBDir,
        repoId: 'repo-b'
      })
    ).toBeNull()
  } finally {
    for (const dir of dirs) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

it('preserves {linkedIssue} across GitHub repository renames while rejecting unrelated repositories', async () => {
  vi.spyOn(githubIssues, 'getIssue').mockImplementation(
    async (_repoPath, issueNumber, _connectionId, _localGitOptions, repositoryOverride) => {
      if (!repositoryOverride) {
        return null
      }
      const canonicalRepo =
        repositoryOverride.owner === 'acme' && repositoryOverride.repo === 'old-name'
          ? 'current-name'
          : repositoryOverride.repo
      return {
        number: issueNumber,
        title: `Issue ${issueNumber}`,
        state: 'open',
        labels: [],
        url: `https://github.com/${repositoryOverride.owner}/${canonicalRepo}/issues/${issueNumber}`
      }
    }
  )
  const dirs: string[] = []
  const makeCheckout = (originUrl: string): string => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-sc-ai-renamed-repo-'))
    dirs.push(dir)
    execFileSync('git', ['-C', dir, 'init', '-q'])
    execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', originUrl])
    return dir
  }
  try {
    const currentOriginDir = makeCheckout('https://github.com/acme/current-name.git')
    const renamedIssue = await resolveSourceControlAiSameRepoLinkedIssue({
      meta: {
        linkedIssue: 42,
        linkedWorkItem: {
          provider: 'github',
          type: 'issue',
          number: 42,
          title: 'Issue saved before rename',
          url: 'https://github.com/acme/old-name/issues/42',
          repoId: 'repo-renamed'
        }
      },
      repoPath: currentOriginDir,
      repoId: 'repo-renamed'
    })
    expect(renamedIssue).toBe(42)

    // Reverse direction: local origin still uses the old name while the saved issue URL uses the new name.
    const oldOriginDir = makeCheckout('https://github.com/acme/old-name.git')
    expect(
      await resolveSourceControlAiSameRepoLinkedIssue({
        meta: {
          linkedIssue: 42,
          linkedWorkItem: {
            provider: 'github',
            type: 'issue',
            number: 42,
            title: 'Issue saved after rename',
            url: 'https://github.com/acme/current-name/issues/42',
            repoId: 'repo-renamed'
          }
        },
        repoPath: oldOriginDir,
        repoId: 'repo-renamed'
      })
    ).toBe(42)

    // Unrelated cross-repository issue stays rejected even when both repositories exist.
    expect(
      await resolveSourceControlAiSameRepoLinkedIssue({
        meta: {
          linkedIssue: 42,
          linkedWorkItem: {
            provider: 'github',
            type: 'issue',
            number: 42,
            title: 'Issue in unrelated repo',
            url: 'https://github.com/acme/other-repo/issues/42',
            repoId: 'repo-other'
          }
        },
        repoPath: currentOriginDir,
        repoId: 'repo-renamed'
      })
    ).toBeNull()
  } finally {
    for (const dir of dirs) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})
