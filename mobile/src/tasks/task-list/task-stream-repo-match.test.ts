import { describe, expect, it } from 'vitest'
import type { TaskRepo } from '../../../../src/shared/work-items/task-repo-selection'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import {
  activeGitHubListRepoKey,
  buildTaskListIdentity,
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
})
