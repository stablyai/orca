import { afterEach, describe, expect, it, vi } from 'vitest'
import { GITHUB_WORK_ITEMS_SSH_REMOTE_REQUIRED_MESSAGE } from '#shared/github/work-items/work-item-ssh-error'
import type { Repo } from '#shared/repository/repo-types'
import {
  buildTaskPageRepoSourceState,
  resolveTaskPageFailedSourceRepos,
  selectTaskPageUnresolvedSourceRepos
} from '@/components/task-page/task-page-cache-selectors'
import { getTaskPageGitHubRepoArgs } from '@/components/task-page/task-page-source-context'
import { getTaskPageRepoSourceContext } from '@/lib/work-items/task-repo-source-context'
import { useAppStore } from '../../index'
import { inflightWorkItemsRequests } from '../requests/request-coordination'

function makeRepo(overrides: Partial<Repo> & Pick<Repo, 'id' | 'path' | 'displayName'>): Repo {
  return {
    badgeColor: '#000000',
    addedAt: 1,
    ...overrides
  }
}

function makeOkEnvelope(owner: string, repo: string, number = 1) {
  return {
    items: [
      {
        id: `${owner}/${repo}#${number}`,
        type: 'issue' as const,
        number,
        title: `Issue ${number}`,
        state: 'open' as const,
        url: `https://github.com/${owner}/${repo}/issues/${number}`,
        author: 'alice',
        labels: [],
        assignees: [],
        createdAt: '2026-08-01T00:00:00Z',
        updatedAt: '2026-08-01T00:00:00Z'
      }
    ],
    sources: {
      issues: { owner, repo },
      prs: { owner, repo },
      originCandidate: { owner, repo },
      upstreamCandidate: null
    }
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  inflightWorkItemsRequests.clear()
  useAppStore.setState({ repos: [], workItemsCache: {} })
})

describe('GitHub work-items failed repo reporting (#16473)', () => {
  it('returns failedRepos matching failedCount on uncached rejection without polluting workItemsCache freshness', async () => {
    const okRepo = makeRepo({ id: 'repo-ok', path: '/repos/ok', displayName: 'ok-app' })
    const badRepo = makeRepo({ id: 'repo-bad', path: '/repos/bad', displayName: 'bad-app' })
    useAppStore.setState({ repos: [okRepo, badRepo], workItemsCache: {} })

    let badCalls = 0
    const listWorkItems = vi.fn(async (args: { repoId?: string }) => {
      if (args.repoId === 'repo-bad') {
        badCalls += 1
        if (badCalls === 1) {
          throw new Error('gh failed: remote check crashed')
        }
        return makeOkEnvelope('stablyai', 'bad-app', 2)
      }
      return makeOkEnvelope('stablyai', 'ok-app', 1)
    })
    vi.stubGlobal('window', { api: { gh: { listWorkItems } } })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    const repoArgs = getTaskPageGitHubRepoArgs([okRepo, badRepo], new Set())
    const result = await useAppStore.getState().fetchWorkItemsAcrossRepos(repoArgs, 24, 100, '')

    expect(result?.failedCount).toBe(1)
    expect(result?.githubUnavailable).toBe(false)
    expect(result?.failedRepos).toEqual([
      {
        repoId: 'repo-bad',
        path: '/repos/bad',
        executionHostId: undefined,
        sourceContext: repoArgs[1]?.sourceContext,
        message: 'gh failed: remote check crashed',
        errorType: 'unknown'
      }
    ])

    // Must not cache a fake fresh error entry that suppresses non-forced retries for 60s.
    expect(
      useAppStore
        .getState()
        .getCachedWorkItems(badRepo.id, 24, '', badRepo.path, repoArgs[1]?.sourceContext)
    ).toBeNull()
    expect(
      useAppStore.getState().getWorkItemsSourcesAndError(badRepo.id, 24, '', badRepo.path)
    ).toEqual({ sources: null, error: null })

    const sourceStates = buildTaskPageRepoSourceState([okRepo, badRepo], [undefined, undefined])
    const resolved = resolveTaskPageFailedSourceRepos(
      [okRepo, badRepo],
      sourceStates,
      result?.failedRepos ?? []
    )
    expect(resolved).toEqual({
      failedCount: 1,
      failedSourceRepos: [
        {
          repoId: 'repo-bad',
          sourceKey: 'repo-bad::local',
          label: 'bad-app',
          message: 'gh failed: remote check crashed',
          errorType: 'unknown'
        }
      ]
    })

    // Non-forced retry immediately dials listWorkItems again and recovers.
    const retried = await useAppStore.getState().fetchWorkItems(badRepo.id, badRepo.path, 24, '', {
      sourceContext: repoArgs[1]?.sourceContext
    })
    expect(badCalls).toBe(2)
    expect(retried?.map((item) => item.number)).toEqual([2])
  })

  it('reports hostUnreachable repos in failedRepos without dialling IPC or claiming GitHub outage', async () => {
    const localRepo = makeRepo({ id: 'repo-local', path: '/repos/local', displayName: 'local-app' })
    const remoteRepo = makeRepo({
      id: 'repo-remote',
      path: '/srv/remote',
      displayName: 'remote-app',
      executionHostId: 'runtime:devbox'
    })
    useAppStore.setState({ repos: [localRepo, remoteRepo], workItemsCache: {} })

    const listWorkItems = vi.fn(async () => makeOkEnvelope('stablyai', 'local-app', 1))
    vi.stubGlobal('window', { api: { gh: { listWorkItems } } })
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    const repoArgs = getTaskPageGitHubRepoArgs([localRepo, remoteRepo], new Set(['runtime:devbox']))
    const result = await useAppStore.getState().fetchWorkItemsAcrossRepos(repoArgs, 24, 100, '')

    expect(listWorkItems).toHaveBeenCalledTimes(1)
    expect(result?.failedCount).toBe(1)
    expect(result?.githubUnavailable).toBe(false)
    expect(result?.failedRepos).toHaveLength(1)
    expect(result?.failedRepos[0]).toMatchObject({
      repoId: 'repo-remote',
      path: '/srv/remote',
      executionHostId: 'runtime:devbox',
      errorType: 'network_error'
    })

    const sourceStates = buildTaskPageRepoSourceState(
      [localRepo, remoteRepo],
      [undefined, undefined]
    )
    const resolved = resolveTaskPageFailedSourceRepos(
      [localRepo, remoteRepo],
      sourceStates,
      result?.failedRepos ?? []
    )
    expect(resolved.failedCount).toBe(1)
    expect(resolved.failedSourceRepos).toEqual([
      {
        repoId: 'repo-remote',
        sourceKey: 'repo-remote::runtime:devbox',
        label: 'remote-app',
        message: result?.failedRepos[0]?.message ?? '',
        errorType: 'network_error'
      }
    ])
  })

  it('records failedRepos on allowStaleFallback: false without overwriting cached data', async () => {
    const repo = makeRepo({ id: 'repo-cached', path: '/repos/cached', displayName: 'cached-app' })
    useAppStore.setState({ repos: [repo], workItemsCache: {} })

    const listWorkItems = vi
      .fn()
      .mockResolvedValueOnce(makeOkEnvelope('stablyai', 'cached-app', 7))
      .mockRejectedValueOnce(new Error('permission denied'))
    vi.stubGlobal('window', { api: { gh: { listWorkItems } } })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    const sourceContext = getTaskPageRepoSourceContext(repo, 'github')
    await useAppStore.getState().fetchWorkItems(repo.id, repo.path, 24, '', { sourceContext })

    const result = await useAppStore
      .getState()
      .fetchWorkItemsAcrossRepos(
        [{ repoId: repo.id, path: repo.path, sourceContext }],
        24,
        100,
        '',
        { force: true, allowStaleFallback: false }
      )

    expect(result?.items).toEqual([])
    expect(result?.failedCount).toBe(1)
    expect(result?.failedRepos).toMatchObject([
      {
        repoId: 'repo-cached',
        path: '/repos/cached',
        message: 'permission denied',
        errorType: 'unknown'
      }
    ])
    const cachedItems = useAppStore
      .getState()
      .getCachedWorkItems(repo.id, 24, '', repo.path, sourceContext)
    expect(cachedItems?.map((item) => item.number)).toEqual([7])
  })

  it('records requireComplete failures for SSH remote-required and partial uncached envelopes', async () => {
    const sshRepo = makeRepo({
      id: 'repo-ssh',
      path: '/home/dev/ssh-repo',
      displayName: 'ssh-repo',
      connectionId: 'box-1'
    })
    const partialRepo = makeRepo({
      id: 'repo-partial',
      path: '/repos/partial',
      displayName: 'partial-repo'
    })
    useAppStore.setState({ repos: [sshRepo, partialRepo], workItemsCache: {} })

    const listWorkItems = vi.fn(async (args: { repoId?: string }) => {
      if (args.repoId === 'repo-ssh') {
        throw new Error(GITHUB_WORK_ITEMS_SSH_REMOTE_REQUIRED_MESSAGE)
      }
      return {
        items: [],
        sources: {
          issues: { owner: 'stablyai', repo: 'partial-repo' },
          prs: { owner: 'stablyai', repo: 'partial-repo' },
          originCandidate: { owner: 'stablyai', repo: 'partial-repo' },
          upstreamCandidate: null
        },
        errors: {
          issues: { type: 'unknown' as const, message: 'issues query failed' }
        }
      }
    })
    vi.stubGlobal('window', { api: { gh: { listWorkItems } } })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    const sshArgs = getTaskPageGitHubRepoArgs([sshRepo], new Set())
    const nonComplete = await useAppStore.getState().fetchWorkItemsAcrossRepos(sshArgs, 24, 100, '')
    expect(nonComplete?.failedCount).toBe(0)
    expect(nonComplete?.failedRepos).toEqual([])

    const allArgs = getTaskPageGitHubRepoArgs([sshRepo, partialRepo], new Set())
    const complete = await useAppStore
      .getState()
      .fetchWorkItemsAcrossRepos(allArgs, 24, 100, '', { force: true, requireComplete: true })

    expect(complete?.failedCount).toBe(2)
    expect(complete?.failedRepos).toMatchObject([
      {
        repoId: 'repo-ssh',
        path: '/home/dev/ssh-repo',
        message: GITHUB_WORK_ITEMS_SSH_REMOTE_REQUIRED_MESSAGE,
        errorType: 'unknown'
      },
      {
        repoId: 'repo-partial',
        path: '/repos/partial',
        message: 'GitHub work-item fetch returned a partial result.',
        errorType: 'unknown'
      }
    ])
    expect(
      useAppStore
        .getState()
        .getCachedWorkItems(partialRepo.id, 24, '', partialRepo.path, allArgs[1]?.sourceContext)
    ).toBeNull()
  })

  it('retains sourceless envelope.errors.issues in workItemsCache and uses repoLabel fallback', async () => {
    const repo = makeRepo({
      id: 'repo-sourceless',
      path: '/repos/sourceless',
      displayName: 'sourceless-app'
    })
    useAppStore.setState({ repos: [repo], workItemsCache: {} })

    const listWorkItems = vi.fn(async () => ({
      items: [],
      sources: {
        issues: null,
        prs: null,
        originCandidate: null,
        upstreamCandidate: null
      },
      errors: {
        issues: { type: 'unknown' as const, message: 'search unavailable' }
      }
    }))
    vi.stubGlobal('window', { api: { gh: { listWorkItems } } })

    await useAppStore.getState().fetchWorkItems(repo.id, repo.path, 24, '')
    const { sources, error } = useAppStore
      .getState()
      .getWorkItemsSourcesAndError(repo.id, 24, '', repo.path)

    expect(sources).toEqual({
      issues: null,
      prs: null,
      originCandidate: null,
      upstreamCandidate: null
    })
    expect(error).toEqual({ type: 'unknown', message: 'search unavailable' })
    expect(error?.source).toBeUndefined()

    const cacheEntry = Object.values(useAppStore.getState().workItemsCache)[0]
    const states = buildTaskPageRepoSourceState([repo], [cacheEntry])
    expect(states[0]?.repoLabel).toBe('sourceless-app')
    expect(states[0]?.error).toEqual({ type: 'unknown', message: 'search unavailable' })
    expect(selectTaskPageUnresolvedSourceRepos([repo], states)).toEqual([])
  })

  it('preserves twin-repo host separation and deduplicates against cached source errors', () => {
    const localTwin = makeRepo({
      id: 'twin-id',
      path: '/local/app',
      displayName: 'app',
      executionHostId: 'local'
    })
    const remoteTwin = makeRepo({
      id: 'twin-id',
      path: '/remote/app',
      displayName: 'app',
      executionHostId: 'runtime:devbox'
    })
    const sshTwin = makeRepo({
      id: 'twin-id',
      path: '/ssh/app',
      displayName: '',
      connectionId: 'ssh-box'
    })

    const states = buildTaskPageRepoSourceState(
      [localTwin, remoteTwin, sshTwin],
      [
        {
          data: [],
          fetchedAt: 1,
          error: { type: 'rate_limited', message: 'API rate limit' }
        },
        undefined,
        undefined
      ]
    )

    const resolved = resolveTaskPageFailedSourceRepos([localTwin, remoteTwin, sshTwin], states, [
      {
        repoId: 'twin-id',
        path: '/local/app',
        executionHostId: 'local',
        sourceContext: getTaskPageRepoSourceContext(localTwin, 'github'),
        message: 'local error',
        errorType: 'unknown'
      },
      {
        repoId: 'twin-id',
        path: '/remote/app',
        executionHostId: 'runtime:devbox',
        sourceContext: getTaskPageRepoSourceContext(remoteTwin, 'github'),
        message: 'remote unreachable',
        errorType: 'network_error'
      },
      {
        repoId: 'twin-id',
        path: '/ssh/app',
        sourceContext: getTaskPageRepoSourceContext(sshTwin, 'github'),
        message: 'ssh failed',
        errorType: 'unknown'
      }
    ])

    // Local twin is counted in failedCount but deduplicated from failedSourceRepos because states[0].error already renders it.
    expect(resolved).toEqual({
      failedCount: 3,
      failedSourceRepos: [
        {
          repoId: 'twin-id',
          sourceKey: 'twin-id::runtime:devbox',
          label: 'app',
          message: 'remote unreachable',
          errorType: 'network_error'
        },
        {
          repoId: 'twin-id',
          sourceKey: 'twin-id::ssh:ssh-box',
          label: '/ssh/app',
          message: 'ssh failed',
          errorType: 'unknown'
        }
      ]
    })

    // Deselecting the remote twin must not cross-match its failure onto the surviving local twin.
    const localOnly = resolveTaskPageFailedSourceRepos(
      [localTwin],
      [states[0]!],
      [
        {
          repoId: 'twin-id',
          path: '/remote/app',
          executionHostId: 'runtime:devbox',
          sourceContext: getTaskPageRepoSourceContext(remoteTwin, 'github'),
          message: 'remote unreachable',
          errorType: 'network_error'
        }
      ]
    )
    expect(localOnly).toEqual({ failedCount: 0, failedSourceRepos: [] })
  })
})
