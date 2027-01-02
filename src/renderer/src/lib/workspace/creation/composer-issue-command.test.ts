import { afterEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import { useAppStore } from '@/store/index'
import {
  doesGitHubLinkedIssueMatchTargetRepo,
  resolveTrustedComposerIssueCommand
} from './composer-issue-command'
import type { WorktreeCreationRequest } from './pending-worktree-creation'
import { prepareWorktreeCreationHooks } from './worktree-creation-hook-preparation'

function makeRepo(overrides: Partial<Repo> & Pick<Repo, 'id' | 'path'>): Repo {
  return {
    displayName: overrides.id,
    badgeColor: '#666666',
    addedAt: 1,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    ...overrides
  }
}

const repoA = makeRepo({
  id: 'repo-a',
  path: '/Users/dev/repo-a',
  displayName: 'Repo A',
  gitRemoteIdentity: {
    canonicalKey: 'github.com/acme/repo-a',
    remoteName: 'origin',
    remoteUrl: 'https://github.com/acme/repo-a.git'
  }
})

const repoB = makeRepo({
  id: 'repo-b',
  path: '/Users/dev/home-repo',
  displayName: 'Home Repo',
  gitRemoteIdentity: {
    canonicalKey: 'github.com/acme/home-repo',
    remoteName: 'origin',
    remoteUrl: 'https://github.com/acme/home-repo.git'
  }
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('doesGitHubLinkedIssueMatchTargetRepo', () => {
  it('returns false when a GitHub issue from repo A targets repo B', () => {
    const issueFromA = {
      url: 'https://github.com/acme/repo-a/issues/42',
      repoId: repoA.id
    }

    expect(
      doesGitHubLinkedIssueMatchTargetRepo({
        linkedWorkItem: issueFromA,
        selectedRepo: repoB,
        selectedRepoSlug: { owner: 'acme', repo: 'home-repo' }
      })
    ).toBe(false)

    // Even before async repoSlug resolves, gitRemoteIdentity and repoId prove repo B differs.
    expect(
      doesGitHubLinkedIssueMatchTargetRepo({
        linkedWorkItem: issueFromA,
        selectedRepo: repoB,
        selectedRepoSlug: null
      })
    ).toBe(false)

    // Pasted cross-repo URLs have no repoId and still must not match repo B.
    expect(
      doesGitHubLinkedIssueMatchTargetRepo({
        linkedWorkItem: { url: 'https://github.com/acme/repo-a/issues/42' },
        selectedRepo: repoB,
        selectedRepoSlug: null
      })
    ).toBe(false)

    // Same owner/repo on a different GitHub host (GHES vs github.com) must not match.
    expect(
      doesGitHubLinkedIssueMatchTargetRepo({
        linkedWorkItem: { url: 'https://ghe.corp.internal/acme/repo-a/issues/42' },
        selectedRepo: repoA,
        selectedRepoSlug: { owner: 'acme', repo: 'repo-a' }
      })
    ).toBe(false)

    // Same GHES hostname on different HTTPS ports must not match before target slug resolution.
    const ghePort9443Repo = makeRepo({
      id: 'repo-ghe-9443',
      path: '/Users/dev/ghe-app',
      gitRemoteIdentity: {
        canonicalKey: 'ghe.example.com/acme/app',
        remoteName: 'origin',
        remoteUrl: 'https://ghe.example.com:9443/acme/app.git'
      }
    })
    expect(
      doesGitHubLinkedIssueMatchTargetRepo({
        linkedWorkItem: { url: 'https://ghe.example.com:8443/acme/app/issues/42' },
        selectedRepo: ghePort9443Repo,
        selectedRepoSlug: null
      })
    ).toBe(false)

    const gheDefaultPortRepo = makeRepo({
      id: 'repo-ghe-443',
      path: '/Users/dev/ghe-default',
      gitRemoteIdentity: {
        canonicalKey: 'ghe.example.com/acme/app',
        remoteName: 'origin',
        remoteUrl: 'https://ghe.example.com/acme/app.git'
      }
    })
    expect(
      doesGitHubLinkedIssueMatchTargetRepo({
        linkedWorkItem: { url: 'https://ghe.example.com:8443/acme/app/issues/42' },
        selectedRepo: gheDefaultPortRepo,
        selectedRepoSlug: null
      })
    ).toBe(false)
  })

  it('returns true when the linked GitHub issue belongs to the target repository', () => {
    const issueFromA = {
      url: 'https://github.com/acme/repo-a/issues/42',
      repoId: repoA.id
    }

    expect(
      doesGitHubLinkedIssueMatchTargetRepo({
        linkedWorkItem: issueFromA,
        selectedRepo: repoA,
        selectedRepoSlug: { owner: 'acme', repo: 'repo-a' }
      })
    ).toBe(true)

    expect(
      doesGitHubLinkedIssueMatchTargetRepo({
        linkedWorkItem: issueFromA,
        selectedRepo: repoA,
        selectedRepoSlug: null
      })
    ).toBe(true)

    const repoWithoutRemote = makeRepo({
      id: 'repo-local-only',
      path: '/Users/dev/local-only'
    })
    expect(
      doesGitHubLinkedIssueMatchTargetRepo({
        linkedWorkItem: {
          url: 'https://github.com/acme/local-only/issues/9',
          repoId: repoWithoutRemote.id
        },
        selectedRepo: repoWithoutRemote,
        selectedRepoSlug: null
      })
    ).toBe(true)

    // Matching explicit HTTPS ports, default-port equivalence, and SSH remotes still match.
    const ghePort8443Repo = makeRepo({
      id: 'repo-ghe-8443',
      path: '/Users/dev/ghe-8443',
      gitRemoteIdentity: {
        canonicalKey: 'ghe.example.com/acme/app',
        remoteName: 'origin',
        remoteUrl: 'https://ghe.example.com:8443/acme/app.git'
      }
    })
    expect(
      doesGitHubLinkedIssueMatchTargetRepo({
        linkedWorkItem: { url: 'https://ghe.example.com:8443/acme/app/issues/42' },
        selectedRepo: ghePort8443Repo,
        selectedRepoSlug: null
      })
    ).toBe(true)

    const defaultPortRepo = makeRepo({
      id: 'repo-default-443',
      path: '/Users/dev/default-443',
      gitRemoteIdentity: {
        canonicalKey: 'github.com/acme/app',
        remoteName: 'origin',
        remoteUrl: 'https://github.com:443/acme/app.git'
      }
    })
    expect(
      doesGitHubLinkedIssueMatchTargetRepo({
        linkedWorkItem: { url: 'https://github.com/acme/app/issues/42' },
        selectedRepo: defaultPortRepo,
        selectedRepoSlug: null
      })
    ).toBe(true)

    const sshRemoteRepo = makeRepo({
      id: 'repo-ssh-origin',
      path: '/Users/dev/ssh-origin',
      gitRemoteIdentity: {
        canonicalKey: 'github.com/acme/app',
        remoteName: 'origin',
        remoteUrl: 'git@github.com:acme/app.git'
      }
    })
    expect(
      doesGitHubLinkedIssueMatchTargetRepo({
        linkedWorkItem: { url: 'https://github.com/acme/app/issues/42' },
        selectedRepo: sshRemoteRepo,
        selectedRepoSlug: null
      })
    ).toBe(true)
  })
})

describe('resolveTrustedComposerIssueCommand', () => {
  it('skips bare {{issue}} templates for cross-repo GitHub issues without emitting a literal placeholder', () => {
    expect(
      resolveTrustedComposerIssueCommand({
        enabled: true,
        provider: 'github',
        issueNumber: 42,
        artifactUrl: 'https://github.com/acme/repo-a/issues/42',
        template: 'gh issue view {{issue}}',
        trustDecision: 'run',
        issueNumberMatchesTargetRepo: false
      })
    ).toEqual({ status: 'skipped-cross-repo-issue-number' })

    expect(
      resolveTrustedComposerIssueCommand({
        enabled: true,
        provider: 'github',
        issueNumber: 42,
        artifactUrl: 'https://github.com/acme/repo-a/issues/42',
        template: 'claude "Work on {{issue}} ({{artifact_url}})"',
        trustDecision: 'run',
        issueNumberMatchesTargetRepo: false
      })
    ).toEqual({ status: 'skipped-cross-repo-issue-number' })
  })

  it('keeps {{artifact_url}} commands working for cross-repo issues and {{issue}} working for same-repo issues', () => {
    expect(
      resolveTrustedComposerIssueCommand({
        enabled: true,
        provider: 'github',
        issueNumber: 42,
        artifactUrl: 'https://github.com/acme/repo-a/issues/42',
        template: 'claude "Complete {{artifact_url}}"',
        trustDecision: 'run',
        issueNumberMatchesTargetRepo: false
      })
    ).toEqual({
      status: 'run',
      issueCommand: {
        command: 'claude "Complete https://github.com/acme/repo-a/issues/42"'
      }
    })

    expect(
      resolveTrustedComposerIssueCommand({
        enabled: true,
        provider: 'github',
        issueNumber: 42,
        artifactUrl: 'https://github.com/acme/repo-a/issues/42',
        template: 'gh issue view {{issue}}',
        trustDecision: 'run',
        issueNumberMatchesTargetRepo: true
      })
    ).toEqual({
      status: 'run',
      issueCommand: {
        command: 'gh issue view 42'
      }
    })
  })
})

describe('prepareWorktreeCreationHooks cross-repo issue command guard', () => {
  function setupPendingCreation(
    creationId: string,
    issueCommandSource: NonNullable<WorktreeCreationRequest['hookPreparation']>['issueCommand']
  ): WorktreeCreationRequest {
    const request: WorktreeCreationRequest = {
      repoId: repoB.id,
      name: 'fix-issue-42',
      setupDecision: 'skip',
      agent: null,
      pendingFirstAgentMessageRename: false,
      note: '',
      startupPlan: null,
      quickPrompt: '',
      quickTelemetry: null,
      linkedIssue: 42,
      linkedWorkItem: {
        provider: 'github',
        type: 'issue',
        number: 42,
        title: 'Cross repo issue',
        url: 'https://github.com/acme/repo-a/issues/42',
        repoId: repoA.id
      },
      hookPreparation: {
        executionHostId: LOCAL_EXECUTION_HOST_ID,
        keepsSetupAnswer: true,
        issueCommand: issueCommandSource
      }
    }
    useAppStore.setState({
      repos: [repoA, repoB],
      pendingWorktreeCreations: {
        [creationId]: {
          creationId,
          request,
          status: 'creating',
          phase: 'creating',
          startedAt: 1,
          indeterminate: false,
          loaderVisible: true
        }
      }
    })
    return request
  }

  it('skips a cross-repo {{issue}} command without prompting for trust', async () => {
    const creationId = 'creation-cross-repo-skip'
    const request = setupPendingCreation(creationId, {
      provider: 'github',
      issueNumber: 42,
      artifactUrl: 'https://github.com/acme/repo-a/issues/42',
      issueNumberMatchesTargetRepo: false
    })
    const askHookQuestion = vi.fn()
    useAppStore.setState({ askHookQuestion })
    vi.spyOn(toast, 'warning').mockImplementation(() => '')
    vi.stubGlobal('window', {
      api: {
        hooks: {
          readIssueCommand: vi.fn().mockResolvedValue({
            status: 'ok',
            source: 'shared',
            sharedContent: 'gh issue view {{issue}}',
            localContent: null,
            effectiveContent: 'gh issue view {{issue}}',
            localFilePath: ''
          })
        }
      }
    })

    const prepared = await prepareWorktreeCreationHooks(creationId, request)

    expect(prepared?.issueCommand).toBeUndefined()
    expect(askHookQuestion).not.toHaveBeenCalled()
  })

  it('still runs an {{artifact_url}} issue command for a cross-repo GitHub issue', async () => {
    const creationId = 'creation-cross-repo-artifact-url'
    const request = setupPendingCreation(creationId, {
      provider: 'github',
      issueNumber: 42,
      artifactUrl: 'https://github.com/acme/repo-a/issues/42',
      issueNumberMatchesTargetRepo: false
    })
    vi.spyOn(toast, 'warning').mockImplementation(() => '')
    vi.stubGlobal('window', {
      api: {
        hooks: {
          readIssueCommand: vi.fn().mockResolvedValue({
            status: 'ok',
            source: 'local',
            localUntracked: true,
            sharedContent: null,
            localContent: 'claude "Complete {{artifact_url}}"',
            effectiveContent: 'claude "Complete {{artifact_url}}"',
            localFilePath: '/Users/dev/home-repo/.orca/issue-command'
          })
        }
      }
    })

    const prepared = await prepareWorktreeCreationHooks(creationId, request)

    expect(prepared?.issueCommand).toEqual({
      command: 'claude "Complete https://github.com/acme/repo-a/issues/42"'
    })
  })
})
