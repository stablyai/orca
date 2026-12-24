import { describe, expect, it } from 'vitest'
import type { TaskRepo } from '../../../../src/shared/work-items/task-repo-selection'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import { projectRowTaskItem } from '../project-board/use-project-board-task-sync'
import {
  activeGitHubListRepoKey,
  buildTaskListIdentity,
  matchesRemovedTask,
  planPostMutationListRefresh
} from './task-stream-state-match'

type GitHubItem = Extract<TaskItem, { provider: 'github' }>

const makeItem = (
  repoId: string,
  url: string,
  type: 'issue' | 'pr' = 'issue',
  number = 1
): GitHubItem => ({
  key: `github:${repoId}:${type}:${number}`,
  provider: 'github',
  title: `Item #${number}`,
  subtitle: repoId,
  status: 'open',
  updatedAt: '2026-12-20T00:00:00Z',
  source: {
    id: `${type}:${number}`,
    type,
    number,
    title: `Item #${number}`,
    state: 'open',
    url,
    labels: [],
    updatedAt: '2026-12-20T00:00:00Z',
    author: 'alice',
    repoId,
    repoName: repoId
  }
})

const LIST_BASE = {
  listsGitHub: true,
  provider: 'github' as const,
  githubKind: 'issues' as const,
  githubMode: 'items' as const,
  appliedQuery: 'is:issue is:open'
}

describe('post-mutation GitHub repo scope invariants (STA-32937)', () => {
  it('guards host-less GHES upstream against github.com collisions while matching custom-hostname twins', () => {
    const dotcomRepo: TaskRepo = {
      id: 'dotcom-core',
      kind: 'git',
      upstream: { owner: 'acme', repo: 'core' }
    }
    const ghesFork: TaskRepo = {
      id: 'ghes-fork',
      kind: 'git',
      upstream: { owner: 'acme', repo: 'core' },
      gitRemoteIdentity: {
        canonicalKey: 'ghe.corp.com/alice/core',
        remoteName: 'origin',
        remoteUrl: 'https://ghe.corp.com/alice/core.git'
      }
    }
    const dotcomItem = makeItem('dotcom-core', 'https://github.com/acme/core/issues/1')
    const ghesUpstreamItem = makeItem('ghes-upstream', 'https://ghe.corp.com/acme/core/issues/2')
    const repos = [dotcomRepo, ghesFork]

    const dotcomOnGhesFork = planPostMutationListRefresh({
      captured: buildTaskListIdentity(
        LIST_BASE,
        dotcomRepo.id,
        activeGitHubListRepoKey(repos, dotcomRepo.id)
      ),
      current: {
        ...buildTaskListIdentity(
          LIST_BASE,
          ghesFork.id,
          activeGitHubListRepoKey(repos, ghesFork.id)
        ),
        items: [],
        repos
      },
      sameLoader: false,
      shownNow: true,
      isLoading: false,
      left: dotcomItem
    })
    expect(dotcomOnGhesFork).toEqual({ kind: 'streams-only' })

    const ghesOnGhesFork = planPostMutationListRefresh({
      captured: buildTaskListIdentity(
        LIST_BASE,
        'ghes-upstream',
        activeGitHubListRepoKey(repos, 'ghes-upstream')
      ),
      current: {
        ...buildTaskListIdentity(
          LIST_BASE,
          ghesFork.id,
          activeGitHubListRepoKey(repos, ghesFork.id)
        ),
        items: [],
        repos
      },
      sameLoader: false,
      shownNow: true,
      isLoading: false,
      left: ghesUpstreamItem
    })
    expect(ghesOnGhesFork).toEqual({ kind: 'reload', silent: true, keepPages: false })

    // Custom-hostname GHES twins share canonicalKey without matching github.com/acme/app.
    const corpLocal: TaskRepo = {
      id: 'corp-local',
      kind: 'git',
      upstream: { owner: 'acme', repo: 'app' },
      gitRemoteIdentity: {
        canonicalKey: 'git.corp.internal/acme/app',
        remoteName: 'origin',
        remoteUrl: 'https://git.corp.internal/acme/app.git'
      }
    }
    const corpRemote: TaskRepo = {
      id: 'corp-remote',
      kind: 'git',
      executionHostId: 'ssh:box',
      upstream: { owner: 'acme', repo: 'app' },
      gitRemoteIdentity: {
        canonicalKey: 'git.corp.internal/acme/app',
        remoteName: 'origin',
        remoteUrl: 'https://git.corp.internal/acme/app.git'
      }
    }
    const corpFork: TaskRepo = {
      id: 'corp-fork',
      kind: 'git',
      upstream: { owner: 'acme', repo: 'app', host: 'git.corp.internal' },
      gitRemoteIdentity: {
        canonicalKey: 'git.corp.internal/alice/app',
        remoteName: 'origin',
        remoteUrl: 'https://git.corp.internal/alice/app.git'
      }
    }
    const dotcomAppRepo: TaskRepo = {
      id: 'dotcom-app',
      kind: 'git',
      upstream: { owner: 'acme', repo: 'app' }
    }
    const corpRepos = [corpLocal, corpRemote, corpFork]
    const corpItem = makeItem('corp-remote', 'https://git.corp.internal/acme/app/issues/9')
    const dotcomAppItem = makeItem('dotcom-app', 'https://github.com/acme/app/issues/9')

    expect(
      planPostMutationListRefresh({
        captured: buildTaskListIdentity(
          LIST_BASE,
          corpRemote.id,
          activeGitHubListRepoKey(corpRepos, corpRemote.id)
        ),
        current: {
          ...buildTaskListIdentity(
            LIST_BASE,
            corpLocal.id,
            activeGitHubListRepoKey(corpRepos, corpLocal.id)
          ),
          items: [],
          repos: corpRepos
        },
        sameLoader: false,
        shownNow: true,
        isLoading: false,
        left: corpItem
      })
    ).toEqual({ kind: 'reload', silent: true, keepPages: false })

    // Explicit upstream.host on a custom-hostname GHES fork still matches upstream items before sources load.
    expect(
      planPostMutationListRefresh({
        captured: buildTaskListIdentity(
          LIST_BASE,
          corpRemote.id,
          activeGitHubListRepoKey(corpRepos, corpRemote.id)
        ),
        current: {
          ...buildTaskListIdentity(
            LIST_BASE,
            corpFork.id,
            activeGitHubListRepoKey(corpRepos, corpFork.id)
          ),
          items: [],
          repos: corpRepos
        },
        sameLoader: false,
        shownNow: true,
        isLoading: false,
        left: corpItem
      })
    ).toEqual({ kind: 'reload', silent: true, keepPages: false })

    expect(
      planPostMutationListRefresh({
        captured: buildTaskListIdentity(
          LIST_BASE,
          dotcomAppRepo.id,
          activeGitHubListRepoKey([dotcomAppRepo], dotcomAppRepo.id)
        ),
        current: {
          ...buildTaskListIdentity(
            LIST_BASE,
            corpLocal.id,
            activeGitHubListRepoKey(corpRepos, corpLocal.id)
          ),
          items: [],
          repos: corpRepos
        },
        sameLoader: false,
        shownNow: true,
        isLoading: false,
        left: dotcomAppItem
      })
    ).toEqual({ kind: 'streams-only' })
  })

  it('skips reloading another project when a vanished server repo widens a stale savedRepoKey and scopes merge-queue PRs', () => {
    const repoA: TaskRepo = {
      id: 'repo-a',
      kind: 'git',
      executionHostId: 'ssh:server-1',
      upstream: { owner: 'acme', repo: 'project-a' }
    }
    const repoB: TaskRepo = {
      id: 'repo-b',
      kind: 'git',
      upstream: { owner: 'acme', repo: 'project-b' }
    }
    const itemA = makeItem('repo-a', 'https://github.com/acme/project-a/issues/42')
    const beforeDisconnect = [repoA, repoB]
    const afterDisconnect = [repoB]

    // savedRepoKey stays 'repo-a' after server-1 disconnects, widening reconciled repos onto [repoB].
    const widenedPlan = planPostMutationListRefresh({
      captured: buildTaskListIdentity(
        LIST_BASE,
        repoA.id,
        activeGitHubListRepoKey(beforeDisconnect, repoA.id)
      ),
      current: {
        ...buildTaskListIdentity(
          LIST_BASE,
          repoA.id,
          activeGitHubListRepoKey(afterDisconnect, repoA.id)
        ),
        items: [],
        repos: afterDisconnect
      },
      sameLoader: false,
      shownNow: true,
      isLoading: false,
      left: itemA
    })
    expect(widenedPlan).toEqual({ kind: 'streams-only' })

    // Merge-queue PRs pass left=undefined and mutatedItem=prA: disjoint repoB skips reload.
    const prList = { ...LIST_BASE, githubKind: 'prs' as const, appliedQuery: 'is:pr is:open' }
    const prA = makeItem('repo-a', 'https://github.com/acme/project-a/pull/7', 'pr', 7)
    expect(
      planPostMutationListRefresh({
        captured: buildTaskListIdentity(
          prList,
          repoA.id,
          activeGitHubListRepoKey(beforeDisconnect, repoA.id)
        ),
        current: {
          ...buildTaskListIdentity(
            prList,
            repoB.id,
            activeGitHubListRepoKey(beforeDisconnect, repoB.id)
          ),
          items: [],
          repos: beforeDisconnect
        },
        sameLoader: false,
        shownNow: true,
        isLoading: false,
        mutatedProvider: 'github',
        mutatedItem: prA
      })
    ).toEqual({ kind: 'streams-only' })
  })

  it('compares resolved GitHub repositories before local repoId for fork vs parent issues (STA-33006) and disconnected board items (STA-33007)', () => {
    const forkRepo: TaskRepo = {
      id: 'repo-fork',
      kind: 'git',
      upstream: { owner: 'acme', repo: 'core' },
      gitRemoteIdentity: {
        canonicalKey: 'github.com/alice/core',
        remoteName: 'origin',
        remoteUrl: 'https://github.com/alice/core.git'
      }
    }
    const forkIssue42 = makeItem(
      'repo-fork',
      'https://github.com/alice/core/issues/42',
      'issue',
      42
    )
    const parentIssue42StampedWithForkId: GitHubItem = {
      ...makeItem('repo-fork', 'https://github.com/acme/core/issues/42', 'issue', 42),
      source: {
        ...makeItem('repo-fork', 'https://github.com/acme/core/issues/42', 'issue', 42).source,
        prRepo: { owner: 'acme', repo: 'core', host: 'github.com' }
      }
    }
    const parentIssue42WithoutRepoId: GitHubItem = {
      ...makeItem('', 'https://github.com/acme/core/issues/42', 'issue', 42),
      source: {
        ...makeItem('', 'https://github.com/acme/core/issues/42', 'issue', 42).source,
        prRepo: { owner: 'acme', repo: 'core', host: 'github.com' }
      }
    }
    const upstreamIssue42InForkCache = makeItem(
      'repo-fork',
      'https://github.com/acme/core/issues/42',
      'issue',
      42
    )

    // Fork's own #42 must NEVER match parent's #42 even when both carry repo-fork's local id.
    expect(matchesRemovedTask(forkIssue42, parentIssue42StampedWithForkId)).toBe(false)
    // Parent's #42 cached under repo-fork (when fork reads upstream) MUST match even without repoId.
    expect(matchesRemovedTask(upstreamIssue42InForkCache, parentIssue42WithoutRepoId)).toBe(true)

    const boardIdentity = buildTaskListIdentity(
      { ...LIST_BASE, githubMode: 'project' as const, appliedQuery: '' },
      forkRepo.id,
      activeGitHubListRepoKey([forkRepo], forkRepo.id)
    )
    // Fork with Issues source = origin (alice/core) skips reload when parent acme/core#42 is edited.
    expect(
      planPostMutationListRefresh({
        captured: boardIdentity,
        current: {
          ...buildTaskListIdentity(
            LIST_BASE,
            forkRepo.id,
            activeGitHubListRepoKey([forkRepo], forkRepo.id)
          ),
          items: [forkIssue42],
          repos: [forkRepo],
          githubRepoSources: {
            [forkRepo.id]: {
              issues: { owner: 'alice', repo: 'core' },
              prs: { owner: 'acme', repo: 'core' },
              upstreamCandidate: { owner: 'acme', repo: 'core' }
            }
          }
        },
        sameLoader: false,
        shownNow: true,
        isLoading: false,
        left: parentIssue42StampedWithForkId,
        mutatedProvider: 'github'
      })
    ).toEqual({ kind: 'streams-only' })

    // Fork with Issues source = upstream (acme/core) still reloads when parent acme/core#42 is edited.
    expect(
      planPostMutationListRefresh({
        captured: boardIdentity,
        current: {
          ...buildTaskListIdentity(
            LIST_BASE,
            forkRepo.id,
            activeGitHubListRepoKey([forkRepo], forkRepo.id)
          ),
          items: [upstreamIssue42InForkCache],
          repos: [forkRepo],
          githubRepoSources: {
            [forkRepo.id]: {
              issues: { owner: 'acme', repo: 'core' },
              prs: { owner: 'acme', repo: 'core' },
              upstreamCandidate: { owner: 'acme', repo: 'core' }
            }
          }
        },
        sameLoader: false,
        shownNow: true,
        isLoading: false,
        left: parentIssue42WithoutRepoId,
        mutatedProvider: 'github'
      })
    ).toEqual({ kind: 'reload', silent: true, keepPages: false })

    // Disconnected-server board item (repoId === '') skips unrelated local repo.
    const localRepo: TaskRepo = {
      id: 'repo-local',
      kind: 'git',
      upstream: { owner: 'acme', repo: 'local-app' }
    }
    const disconnectedServerItem: GitHubItem = {
      ...makeItem('', 'https://github.com/acme/server2-app/issues/42', 'issue', 42),
      source: {
        ...makeItem('', 'https://github.com/acme/server2-app/issues/42', 'issue', 42).source,
        prRepo: { owner: 'acme', repo: 'server2-app', host: 'github.com' }
      }
    }
    expect(
      planPostMutationListRefresh({
        captured: buildTaskListIdentity(
          { ...LIST_BASE, githubMode: 'project' as const, appliedQuery: '' },
          localRepo.id,
          activeGitHubListRepoKey([localRepo], localRepo.id)
        ),
        current: {
          ...buildTaskListIdentity(
            LIST_BASE,
            localRepo.id,
            activeGitHubListRepoKey([localRepo], localRepo.id)
          ),
          items: [],
          repos: [localRepo]
        },
        sameLoader: false,
        shownNow: true,
        isLoading: false,
        mutatedProvider: 'github',
        mutatedItem: disconnectedServerItem
      })
    ).toEqual({ kind: 'streams-only' })

    // Unpopulated githubRepoSources: dotcom fork (no gitRemoteIdentity) & custom-hostname GHES fork
    // pinned to issueSourcePreference: 'origin' still skip reload when parent issue is edited.
    const hostlessForkRepo = {
      id: 'repo-hostless-fork',
      kind: 'git' as const,
      issueSourcePreference: 'origin' as const,
      upstream: { owner: 'acme', repo: 'core' }
    }
    const parentStampedHostless = makeItem(
      hostlessForkRepo.id,
      'https://github.com/acme/core/issues/42',
      'issue',
      42
    )
    expect(
      planPostMutationListRefresh({
        captured: boardIdentity,
        current: {
          ...buildTaskListIdentity(
            LIST_BASE,
            hostlessForkRepo.id,
            activeGitHubListRepoKey([hostlessForkRepo], hostlessForkRepo.id)
          ),
          items: [],
          repos: [hostlessForkRepo]
        },
        sameLoader: false,
        shownNow: true,
        isLoading: false,
        left: parentStampedHostless,
        mutatedProvider: 'github'
      })
    ).toEqual({ kind: 'streams-only' })

    const customGhesForkRepo = {
      id: 'corp-fork-origin',
      kind: 'git' as const,
      issueSourcePreference: 'origin' as const,
      upstream: { owner: 'acme', repo: 'core' },
      gitRemoteIdentity: {
        canonicalKey: 'git.corp.internal/alice/core',
        remoteName: 'origin',
        remoteUrl: 'https://git.corp.internal/alice/core.git'
      }
    }
    const customGhesParentStamped = makeItem(
      customGhesForkRepo.id,
      'https://git.corp.internal/acme/core/issues/42',
      'issue',
      42
    )
    expect(
      planPostMutationListRefresh({
        captured: boardIdentity,
        current: {
          ...buildTaskListIdentity(
            LIST_BASE,
            customGhesForkRepo.id,
            activeGitHubListRepoKey([customGhesForkRepo], customGhesForkRepo.id)
          ),
          items: [],
          repos: [customGhesForkRepo]
        },
        sameLoader: false,
        shownNow: true,
        isLoading: false,
        left: customGhesParentStamped,
        mutatedProvider: 'github'
      })
    ).toEqual({ kind: 'streams-only' })

    // projectRowTaskItem strips fork repoId when row targets upstream parent and retains prRepo when repo is null.
    const parentRow = {
      id: 'item-42',
      itemType: 'ISSUE' as const,
      content: {
        number: 42,
        title: 'Parent #42',
        body: '',
        url: 'https://git.corp.internal/acme/core/issues/42',
        state: 'OPEN',
        isDraft: null,
        repository: 'acme/core',
        labels: [],
        assignees: []
      },
      updatedAt: '2026-12-20T00:00:00Z'
    }
    const strippedForkTask = projectRowTaskItem(
      parentRow,
      { ...customGhesForkRepo, displayName: 'core', path: '/work/core' },
      'issue',
      'git.corp.internal'
    )
    expect(strippedForkTask?.source.repoId).toBe('')
    expect(strippedForkTask?.source.prRepo).toEqual({
      owner: 'acme',
      repo: 'core',
      host: 'git.corp.internal'
    })
    const disconnectedTask = projectRowTaskItem(parentRow, null, 'issue', 'git.corp.internal')
    expect(disconnectedTask?.source.repoId).toBe('')
    expect(disconnectedTask?.source.prRepo).toEqual({
      owner: 'acme',
      repo: 'core',
      host: 'git.corp.internal'
    })

    // Fork whose gitRemoteIdentity selected the `upstream` remote (acme/core) with issueSourcePreference: 'origin':
    // parent issue must skip reload, while the fork's own origin issue still reloads switched lists.
    const upstreamRemoteFork = {
      id: 'repo-fork-upstream-remote',
      kind: 'git' as const,
      issueSourcePreference: 'origin' as const,
      upstream: { owner: 'acme', repo: 'core' },
      gitRemoteIdentity: {
        canonicalKey: 'github.com/acme/core',
        remoteName: 'upstream',
        remoteUrl: 'https://github.com/acme/core.git'
      }
    }
    const forkOwnIssue = makeItem(
      upstreamRemoteFork.id,
      'https://github.com/alice/core/issues/42',
      'issue',
      42
    )
    const parentIssueOnUpstreamRemoteFork = makeItem(
      upstreamRemoteFork.id,
      'https://github.com/acme/core/issues/42',
      'issue',
      42
    )
    const forkClosedList = {
      ...buildTaskListIdentity(
        { ...LIST_BASE, appliedQuery: 'is:issue is:closed' },
        upstreamRemoteFork.id,
        activeGitHubListRepoKey([upstreamRemoteFork], upstreamRemoteFork.id)
      ),
      items: [],
      repos: [upstreamRemoteFork]
    }
    expect(
      planPostMutationListRefresh({
        captured: boardIdentity,
        current: forkClosedList,
        sameLoader: false,
        shownNow: true,
        isLoading: false,
        left: parentIssueOnUpstreamRemoteFork,
        mutatedProvider: 'github'
      })
    ).toEqual({ kind: 'streams-only' })
    expect(
      planPostMutationListRefresh({
        captured: buildTaskListIdentity(
          LIST_BASE,
          upstreamRemoteFork.id,
          activeGitHubListRepoKey([upstreamRemoteFork], upstreamRemoteFork.id)
        ),
        current: forkClosedList,
        sameLoader: false,
        shownNow: true,
        isLoading: false,
        left: forkOwnIssue,
        mutatedProvider: 'github'
      })
    ).toEqual({ kind: 'reload', silent: true, keepPages: false })
  })
})
