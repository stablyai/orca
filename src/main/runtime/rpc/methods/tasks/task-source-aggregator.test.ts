import { describe, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import type { PluginTaskListRequest } from '#shared/work-items/unified-task-item'
import {
  listUnifiedTasks,
  listUnifiedTaskSources,
  type TaskSourceAggregatorDeps
} from './task-source-aggregator'
import type { PluginTaskSourceEntry } from './task-source-queries'

function makeRepo(
  overrides: Partial<Repo> & { id: string; displayName: string; path: string }
): Repo {
  return {
    kind: 'git',
    worktreeBasePath: '',
    badgeColor: '#000000',
    addedAt: 0,
    ...overrides
  }
}

function createDeps(overrides: Partial<TaskSourceAggregatorDeps> = {}): TaskSourceAggregatorDeps {
  return {
    listRepos: () => [],
    listWorktreeHints: async () => [],
    getVisibleTaskProviders: () => ['github', 'gitlab', 'linear', 'jira'],
    listPluginTaskSources: async () => [],
    listGitHubRepoWorkItems: async () => ({ items: [] }),
    listGitLabRepoWorkItems: async () => ({ items: [] }),
    isLinearConnected: async () => false,
    listLinearIssues: async () => [],
    isJiraConnected: async () => false,
    listJiraIssues: async () => [],
    queryPluginTaskSource: async () => ({ status: 'ok', data: { items: [] } }),
    ...overrides
  }
}

describe('unified task source aggregator', () => {
  const ghRepo = makeRepo({
    id: 'repo-gh',
    displayName: 'orca',
    path: '/code/orca',
    gitRemoteIdentity: {
      remoteName: 'origin',
      remoteUrl: 'git@github.com:acme/orca.git',
      canonicalKey: 'github.com/acme/orca'
    }
  })
  const gongfengRepo = makeRepo({
    id: 'repo-gf',
    displayName: 'wechat-app',
    path: '/code/wechat-app',
    gitRemoteIdentity: {
      remoteName: 'origin',
      remoteUrl: 'https://git.woa.com/team/wechat-app.git',
      canonicalKey: 'git.woa.com/team/wechat-app'
    }
  })
  const gongfengPlugin: PluginTaskSourceEntry = {
    sourceKey: 'plugin:tencent.gongfeng/gongfeng',
    pluginKey: 'tencent.gongfeng',
    pluginSourceId: 'gongfeng',
    title: 'Gongfeng',
    repoHosts: ['git.woa.com'],
    hasWorker: true,
    hasWorkspaceRead: true
  }
  const uiOnlyPlugin: PluginTaskSourceEntry = {
    sourceKey: 'plugin:acme.board/board',
    pluginKey: 'acme.board',
    pluginSourceId: 'board',
    title: 'Custom Board',
    hasWorker: false
  }

  it('routes repos by git remote across built-in and plugin sources and isolates unsupported plugins', async () => {
    const receivedPluginRequests: PluginTaskListRequest[] = []
    const ghMock = vi.fn(async (repoId: string) => ({
      items: [
        {
          id: `gh-${repoId}`,
          type: 'issue' as const,
          number: 12,
          title: 'GitHub issue',
          state: 'open' as const,
          url: 'https://github.com/acme/orca/issues/12',
          labels: [],
          updatedAt: '2026-12-22T10:00:00Z',
          author: 'alice'
        }
      ]
    }))
    const deps = createDeps({
      listRepos: () => [ghRepo, gongfengRepo],
      listPluginTaskSources: async () => [gongfengPlugin, uiOnlyPlugin],
      listGitHubRepoWorkItems: ghMock,
      isLinearConnected: async () => true,
      listLinearIssues: async () => [
        {
          id: 'lin-1',
          identifier: 'ENG-5',
          title: 'Linear task',
          url: 'https://linear.app/acme/issue/ENG-5',
          state: { name: 'Todo', type: 'unstarted', color: '#888' },
          team: { id: 't1', name: 'Eng', key: 'ENG' },
          labels: [],
          labelIds: [],
          priority: 1,
          updatedAt: '2026-12-22T12:00:00Z'
        }
      ],
      queryPluginTaskSource: async (plugin, req) => {
        receivedPluginRequests.push(req)
        if (plugin.sourceKey === gongfengPlugin.sourceKey) {
          return {
            status: 'ok',
            data: {
              items: [
                {
                  id: 'mr-7',
                  key: '!7',
                  title: 'Gongfeng MR',
                  kind: 'mr',
                  state: 'opened',
                  url: 'https://git.woa.com/team/wechat-app/-/merge_requests/7',
                  repoId: 'repo-gf',
                  updatedAt: '2026-12-22T11:00:00Z'
                }
              ]
            }
          }
        }
        return { status: 'unsupported', message: 'No handler' }
      }
    })

    const result = await listUnifiedTasks(deps, { allSources: true })

    // GitHub only receives the GitHub repo, never the Gongfeng repo.
    expect(ghMock).toHaveBeenCalledTimes(1)
    expect(ghMock).toHaveBeenCalledWith('repo-gh', 50, undefined)

    // Gongfeng plugin only receives the git.woa.com repo with normalized remote metadata.
    expect(receivedPluginRequests).toHaveLength(1)
    expect(receivedPluginRequests[0].projects).toEqual([
      expect.objectContaining({
        id: 'repo-gf',
        remoteHost: 'git.woa.com',
        remoteCanonicalKey: 'git.woa.com/team/wechat-app'
      })
    ])

    // Unified output merges and sorts across Linear, Gongfeng plugin, and GitHub.
    expect(result.items.map((item) => `${item.sourceId}:${item.key}`)).toEqual([
      'linear:ENG-5',
      'plugin:tencent.gongfeng/gongfeng:!7',
      'github:#12'
    ])

    // UI-only plugin reports unsupported gracefully without failing the command.
    expect(result.sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sourceId: 'github', status: 'ok', itemCount: 1 }),
        expect.objectContaining({
          sourceId: 'plugin:tencent.gongfeng/gongfeng',
          status: 'ok',
          itemCount: 1
        }),
        expect.objectContaining({
          sourceId: 'plugin:acme.board/board',
          status: 'unsupported',
          itemCount: 0
        }),
        expect.objectContaining({ sourceId: 'jira', status: 'skipped' })
      ])
    )
  })

  it('auto-scopes to the current worktree repository from cwd and only queries its owning source', async () => {
    const ghMock = vi.fn(async () => ({ items: [] }))
    const linearMock = vi.fn(async () => [])
    const pluginMock = vi.fn(async () => ({
      status: 'ok' as const,
      data: {
        items: [{ id: '1', key: 'T-1', title: 'Scoped Gongfeng task', state: 'open' }]
      }
    }))
    const deps = createDeps({
      listRepos: () => [ghRepo, gongfengRepo],
      listWorktreeHints: async () => [
        { repoId: 'repo-gf', path: '/workspaces/wechat-app/feat-cli' }
      ],
      listPluginTaskSources: async () => [gongfengPlugin],
      listGitHubRepoWorkItems: ghMock,
      isLinearConnected: async () => true,
      listLinearIssues: linearMock,
      queryPluginTaskSource: pluginMock
    })

    const sources = await listUnifiedTaskSources(deps, {
      cwd: '/workspaces/wechat-app/feat-cli/src'
    })
    expect(sources.scopedRepoId).toBe('repo-gf')

    const tasks = await listUnifiedTasks(deps, {
      cwd: '/workspaces/wechat-app/feat-cli/src'
    })
    expect(ghMock).not.toHaveBeenCalled()
    expect(linearMock).not.toHaveBeenCalled()
    expect(pluginMock).toHaveBeenCalledTimes(1)
    expect(tasks.items).toHaveLength(1)
    expect(tasks.items[0].sourceId).toBe('plugin:tencent.gongfeng/gongfeng')
  })

  it('isolates single-source failures and supports querying by short plugin source id', async () => {
    const deps = createDeps({
      listRepos: () => [ghRepo, gongfengRepo],
      listPluginTaskSources: async () => [gongfengPlugin],
      listGitHubRepoWorkItems: async () => {
        throw new Error('gh auth expired')
      },
      queryPluginTaskSource: async () => ({
        status: 'ok',
        data: [{ id: '9', title: 'Healthy plugin task' }]
      })
    })

    const all = await listUnifiedTasks(deps, { allSources: true })
    expect(all.items).toHaveLength(1)
    expect(all.items[0].title).toBe('Healthy plugin task')
    expect(all.sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceId: 'github',
          status: 'error',
          message: expect.stringContaining('gh auth expired')
        }),
        expect.objectContaining({
          sourceId: 'plugin:tencent.gongfeng/gongfeng',
          status: 'ok',
          itemCount: 1
        })
      ])
    )

    const targeted = await listUnifiedTasks(deps, { source: 'gongfeng' })
    expect(targeted.sources).toHaveLength(1)
    expect(targeted.sources[0].sourceId).toBe('plugin:tencent.gongfeng/gongfeng')

    await expect(listUnifiedTasks(deps, { source: 'nonexistent' })).rejects.toThrow(
      /Unknown task source/
    )
  })

  it('rejects malformed plugin payloads, passes state queries to providers, and falls back when a plugin lacks tasks.list', async () => {
    const ghMock = vi.fn(async (_repoId: string, _limit: number, _query?: string) => ({
      items: [],
      errors: { issues: { message: 'GitHub 403 rate limit' } }
    }))
    const glMock = vi.fn(async () => ({
      items: [
        {
          id: 'gl-fallback-1',
          type: 'mr' as const,
          number: 3,
          title: 'Fallback GitLab MR',
          state: 'opened' as const,
          url: 'https://git.woa.com/team/wechat-app/-/merge_requests/3',
          author: 'alice',
          labels: [],
          updatedAt: '2026-12-22T12:00:00Z'
        }
      ]
    }))
    const jiraSearchMock = vi.fn(async () => [])
    const linearListMock = vi.fn(async () => [])
    const overlappingGithubPlugin: PluginTaskSourceEntry = {
      sourceKey: 'plugin:acme.gh-mirror/gh',
      pluginKey: 'acme.gh-mirror',
      pluginSourceId: 'gh',
      title: 'GH Mirror',
      repoHosts: ['github.com'],
      hasWorker: true,
      hasWorkspaceRead: true
    }
    const deps = createDeps({
      listRepos: () => [ghRepo, gongfengRepo],
      listPluginTaskSources: async () => [gongfengPlugin, overlappingGithubPlugin],
      listGitHubRepoWorkItems: ghMock,
      listGitLabRepoWorkItems: glMock,
      isLinearConnected: async () => true,
      listLinearIssues: linearListMock,
      isJiraConnected: async () => true,
      searchJiraIssues: jiraSearchMock,
      queryPluginTaskSource: async () => ({
        status: 'unsupported',
        message: 'No tasks.list handler'
      })
    })

    const fallbackRun = await listUnifiedTasks(deps, {
      allSources: true,
      state: 'closed',
      query: 'release'
    })
    // Closed GitHub queries include both closed and merged PRs, and overlapping fallback does not double-query repo-gh.
    const ghCallsForGhRepo = ghMock.mock.calls.filter(([repoId]) => repoId === 'repo-gh')
    expect(ghCallsForGhRepo).toEqual([
      ['repo-gh', 50, 'state:closed release'],
      ['repo-gh', 50, 'state:merged release']
    ])
    expect(linearListMock).toHaveBeenCalledWith('closed', 50)
    expect(jiraSearchMock).toHaveBeenCalledWith(
      'statusCategory = Done AND text ~ "release" ORDER BY updated DESC',
      50
    )
    expect(glMock).toHaveBeenCalledWith('repo-gf', 'closed', 50, 'release')
    expect(fallbackRun.items.map((item) => item.key)).toEqual(['!3'])
    expect(fallbackRun.sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceId: 'github',
          status: 'error',
          message: expect.stringContaining('GitHub 403 rate limit')
        }),
        expect.objectContaining({
          sourceId: 'plugin:tencent.gongfeng/gongfeng',
          status: 'unsupported'
        })
      ])
    )

    const malformed = await listUnifiedTasks(
      createDeps({
        listRepos: () => [gongfengRepo],
        listPluginTaskSources: async () => [gongfengPlugin],
        queryPluginTaskSource: async () => ({ status: 'ok', data: { unexpected: true } })
      }),
      { source: 'gongfeng' }
    )
    expect(malformed.sources[0]).toMatchObject({
      sourceId: 'plugin:tencent.gongfeng/gongfeng',
      status: 'error'
    })

    const allInvalidRows = await listUnifiedTasks(
      createDeps({
        listRepos: () => [gongfengRepo],
        listPluginTaskSources: async () => [gongfengPlugin],
        queryPluginTaskSource: async () => ({
          status: 'ok',
          data: { items: [null, { id: 'bad', title: '   ' }] }
        })
      }),
      { source: 'gongfeng' }
    )
    expect(allInvalidRows.sources[0]).toMatchObject({
      sourceId: 'plugin:tencent.gongfeng/gongfeng',
      status: 'error'
    })

    // A plugin without workspace:read must not receive repository paths or remote identities.
    const noGrantRequests: PluginTaskListRequest[] = []
    await listUnifiedTasks(
      createDeps({
        listRepos: () => [gongfengRepo],
        listPluginTaskSources: async () => [{ ...gongfengPlugin, hasWorkspaceRead: false }],
        queryPluginTaskSource: async (_plugin, request) => {
          noGrantRequests.push(request)
          return { status: 'ok', data: { items: [] } }
        }
      }),
      { source: 'gongfeng' }
    )
    expect(noGrantRequests).toHaveLength(1)
    expect(noGrantRequests[0].projects).toEqual([])

    // Explicit --source <plugin> --repo <id> forwards the requested repo; without --repo, plugin isolation stays enforced.
    const targetedRequests: PluginTaskListRequest[] = []
    await listUnifiedTasks(
      createDeps({
        listRepos: () => [ghRepo, gongfengRepo],
        listPluginTaskSources: async () => [gongfengPlugin],
        queryPluginTaskSource: async (_plugin, request) => {
          targetedRequests.push(request)
          return { status: 'ok', data: { items: [] } }
        }
      }),
      { source: 'gongfeng', repo: 'repo-gh' }
    )
    expect(targetedRequests[0]?.projects.map((project) => project.id)).toEqual(['repo-gh'])

    const sourceOnlyRequests: PluginTaskListRequest[] = []
    await listUnifiedTasks(
      createDeps({
        listRepos: () => [ghRepo, gongfengRepo],
        listPluginTaskSources: async () => [gongfengPlugin],
        queryPluginTaskSource: async (_plugin, request) => {
          sourceOnlyRequests.push(request)
          return { status: 'ok', data: { items: [] } }
        }
      }),
      { source: 'gongfeng' }
    )
    expect(sourceOnlyRequests[0]?.projects.map((project) => project.id)).toEqual(['repo-gf'])

    // GitHub closed queries must preserve succeeded closed items if the parallel merged query fails.
    const partialClosed = await listUnifiedTasks(
      createDeps({
        listRepos: () => [ghRepo],
        listGitHubRepoWorkItems: async (_repoId, _limit, query) => {
          if (query?.includes('state:merged')) {
            throw new Error('merged search failed')
          }
          return {
            items: [
              {
                type: 'issue',
                id: 'gh-closed-1',
                number: 77,
                title: 'Already closed issue',
                state: 'closed',
                url: 'https://github.com/stablyai/orca/issues/77',
                author: 'octocat',
                labels: [],
                updatedAt: '2026-12-23T09:00:00Z'
              }
            ]
          }
        }
      }),
      { source: 'github', state: 'closed' }
    )
    expect(partialClosed.items.map((item) => item.key)).toEqual(['#77'])
    expect(partialClosed.sources[0]).toMatchObject({
      sourceId: 'github',
      status: 'ok',
      message: expect.stringContaining('merged search failed')
    })

    // Unscoped automatic listings must not forward search queries to repo-scoped plugins with zero matched repos.
    const unrelatedPluginQuery = vi.fn(async () => ({ status: 'ok' as const, data: { items: [] } }))
    const unscopedWithQuery = await listUnifiedTasks(
      createDeps({
        listRepos: () => [ghRepo],
        listPluginTaskSources: async () => [gongfengPlugin],
        queryPluginTaskSource: unrelatedPluginQuery
      }),
      { query: 'confidential-key' }
    )
    expect(unrelatedPluginQuery).not.toHaveBeenCalled()
    expect(unscopedWithQuery.sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceId: 'plugin:tencent.gongfeng/gongfeng',
          status: 'skipped'
        })
      ])
    )
  })

  it('merges GitLab closed and merged MRs, isolates cwd scope by host, rejects failed worktree lookup, and requires fallback opt-in for auto plugin routing', async () => {
    const glRepo = makeRepo({
      id: 'repo-gl',
      displayName: 'gl-app',
      path: '/code/gl-app',
      gitRemoteIdentity: {
        remoteName: 'origin',
        remoteUrl: 'https://gitlab.com/team/gl-app.git',
        canonicalKey: 'gitlab.com/team/gl-app'
      }
    })
    const seenGitLabStates: string[] = []
    const glClosed = await listUnifiedTasks(
      createDeps({
        listRepos: () => [glRepo],
        listGitLabRepoWorkItems: async (_repoId, state) => {
          seenGitLabStates.push(state)
          if (state === 'merged') {
            return {
              items: [
                {
                  type: 'mr',
                  id: 'gl-mr-5',
                  number: 5,
                  title: 'Merged MR',
                  state: 'merged',
                  url: 'https://gitlab.com/team/gl-app/-/merge_requests/5',
                  author: 'alice',
                  labels: [],
                  updatedAt: '2026-12-28T10:00:00Z'
                }
              ]
            }
          }
          return {
            items: [
              {
                type: 'issue',
                id: 'gl-issue-2',
                number: 2,
                title: 'Closed issue',
                state: 'closed',
                url: 'https://gitlab.com/team/gl-app/-/issues/2',
                author: 'bob',
                labels: [],
                updatedAt: '2026-12-28T09:00:00Z'
              }
            ]
          }
        }
      }),
      { source: 'gitlab', state: 'closed' }
    )
    expect(seenGitLabStates).toEqual(['closed', 'merged'])
    expect(glClosed.items.map((item) => item.key)).toEqual(['!5', '#2'])

    // Same path on SSH and local hosts must stay scoped to the caller host.
    const sshRepo = makeRepo({
      id: 'repo-ssh',
      displayName: 'app-ssh',
      path: '/code/app',
      executionHostId: 'ssh:box-1'
    })
    const localRepo = makeRepo({
      id: 'repo-local',
      displayName: 'app-local',
      path: '/code/app',
      executionHostId: 'local'
    })
    const localScoped = await listUnifiedTaskSources(
      createDeps({ listRepos: () => [sshRepo, localRepo] }),
      { cwd: '/code/app/sub', hostId: 'local' }
    )
    expect(localScoped.scopedRepoId).toBe('repo-local')
    const sshScoped = await listUnifiedTaskSources(
      createDeps({ listRepos: () => [sshRepo, localRepo] }),
      { cwd: '/code/app/sub', hostId: 'ssh:box-1' }
    )
    expect(sshScoped.scopedRepoId).toBe('repo-ssh')

    // Worktree hint lookup rejection outside registered repo roots must not widen to all repos.
    await expect(
      listUnifiedTasks(
        createDeps({
          listRepos: () => [ghRepo],
          listWorktreeHints: async () => {
            throw new Error('worktree catalog unavailable')
          }
        }),
        { cwd: '/tmp/managed-worktree', hostId: 'local' }
      )
    ).rejects.toThrow('worktree catalog unavailable')

    // Plugins declaring neither repoHosts nor fallback stay out of automatic dispatch, while manual --source still works.
    const unlistedRepo = makeRepo({
      id: 'repo-unowned',
      displayName: 'internal-app',
      path: '/code/internal-app',
      gitRemoteIdentity: {
        remoteName: 'origin',
        remoteUrl: 'https://git.internal.example/team/internal-app.git',
        canonicalKey: 'git.internal.example/team/internal-app'
      }
    })
    const plainPlugin: PluginTaskSourceEntry = {
      sourceKey: 'plugin:acme.plain/plain',
      pluginKey: 'acme.plain',
      pluginSourceId: 'plain',
      title: 'Plain Tracker',
      hasWorker: true,
      hasWorkspaceRead: true
    }
    const plainQuery = vi.fn(async () => ({ status: 'ok' as const, data: { items: [] } }))
    const autoList = await listUnifiedTasks(
      createDeps({
        listRepos: () => [unlistedRepo],
        listPluginTaskSources: async () => [plainPlugin],
        queryPluginTaskSource: plainQuery
      }),
      { query: 'secret-token' }
    )
    expect(plainQuery).not.toHaveBeenCalled()
    expect(autoList.sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sourceId: plainPlugin.sourceKey, status: 'skipped' })
      ])
    )
    await listUnifiedTasks(
      createDeps({
        listRepos: () => [unlistedRepo],
        listPluginTaskSources: async () => [plainPlugin],
        queryPluginTaskSource: plainQuery
      }),
      { source: 'plain', query: 'secret-token' }
    )
    expect(plainQuery).toHaveBeenCalledTimes(1)

    // Overlapping plugin host declaration takes exclusive auto ownership so GitHub is not double-queried.
    const overlapPlugin: PluginTaskSourceEntry = {
      sourceKey: 'plugin:acme.gh-mirror/gh',
      pluginKey: 'acme.gh-mirror',
      pluginSourceId: 'gh',
      title: 'GH Mirror',
      repoHosts: ['github.com'],
      hasWorker: true,
      hasWorkspaceRead: true
    }
    const overlapGhMock = vi.fn(async () => ({ items: [] }))
    const overlapRun = await listUnifiedTasks(
      createDeps({
        listRepos: () => [ghRepo],
        listPluginTaskSources: async () => [overlapPlugin],
        listGitHubRepoWorkItems: overlapGhMock,
        queryPluginTaskSource: async () => ({
          status: 'ok',
          data: { items: [{ id: 'p-1', key: '#1', title: 'Plugin-owned item', state: 'open' }] }
        })
      }),
      { allSources: true }
    )
    expect(overlapGhMock).not.toHaveBeenCalled()
    expect(overlapRun.items.map((item) => item.sourceId)).toEqual([overlapPlugin.sourceKey])

    // Explicit --repo path disambiguates across hosts using hostId and rejects ambiguous cross-host paths.
    const sshRepo2 = makeRepo({
      id: 'repo-ssh-2',
      displayName: 'app-ssh-2',
      path: '/code/app',
      executionHostId: 'ssh:box-2'
    })
    const localRepoByPath = await listUnifiedTaskSources(
      createDeps({ listRepos: () => [sshRepo, localRepo] }),
      { repo: '/code/app', hostId: 'local' }
    )
    expect(localRepoByPath.scopedRepoId).toBe('repo-local')
    const sshRepoByPath = await listUnifiedTaskSources(
      createDeps({ listRepos: () => [sshRepo, localRepo] }),
      { repo: '/code/app', hostId: 'ssh:box-1' }
    )
    expect(sshRepoByPath.scopedRepoId).toBe('repo-ssh')
    await expect(
      listUnifiedTaskSources(createDeps({ listRepos: () => [sshRepo, sshRepo2] }), {
        repo: '/code/app',
        hostId: 'local'
      })
    ).rejects.toThrow(/not on the current host/)

    // A sole path or displayName match on another host must not be selected silently; explicit ID still works.
    await expect(
      listUnifiedTaskSources(createDeps({ listRepos: () => [sshRepo] }), {
        repo: '/code/app',
        hostId: 'local'
      })
    ).rejects.toThrow(/Pass a repository ID/)
    await expect(
      listUnifiedTaskSources(createDeps({ listRepos: () => [sshRepo] }), {
        repo: 'app-ssh',
        hostId: 'local'
      })
    ).rejects.toThrow(/Pass a repository ID/)
    const crossHostById = await listUnifiedTaskSources(createDeps({ listRepos: () => [sshRepo] }), {
      repo: 'repo-ssh',
      hostId: 'local'
    })
    expect(crossHostById.scopedRepoId).toBe('repo-ssh')

    // Chained unsupported plugin owners must keep falling back until a built-in handler serves the repo.
    const overlapPlugin2: PluginTaskSourceEntry = {
      sourceKey: 'plugin:acme.gh-mirror-2/gh2',
      pluginKey: 'acme.gh-mirror-2',
      pluginSourceId: 'gh2',
      title: 'GH Mirror 2',
      repoHosts: ['github.com'],
      hasWorker: true,
      hasWorkspaceRead: true
    }
    const chainedRun = await listUnifiedTasks(
      createDeps({
        listRepos: () => [ghRepo],
        listPluginTaskSources: async () => [overlapPlugin, overlapPlugin2],
        listGitHubRepoWorkItems: async () => ({
          items: [
            {
              id: 'gh-chained-1',
              type: 'issue',
              number: 99,
              title: 'Reached GitHub after two unsupported plugins',
              state: 'open',
              url: 'https://github.com/acme/orca/issues/99',
              author: 'alice',
              labels: [],
              updatedAt: '2026-12-29T10:00:00Z'
            }
          ]
        }),
        queryPluginTaskSource: async () => ({ status: 'unsupported', message: 'No handler' })
      }),
      { allSources: true }
    )
    expect(chainedRun.items.map((item) => `${item.sourceId}:${item.key}`)).toEqual(['github:#99'])

    // Plugin discovery failure must not block built-in queries and remains visible in source diagnostics.
    const failingDiscoveryDeps = createDeps({
      listRepos: () => [ghRepo],
      listPluginTaskSources: async () => {
        throw new Error('plugin runtime bootstrap failed')
      },
      listGitHubRepoWorkItems: async () => ({
        items: [
          {
            id: 'gh-disc-1',
            type: 'issue',
            number: 101,
            title: 'Built-in still works',
            state: 'open',
            url: 'https://github.com/acme/orca/issues/101',
            author: 'bob',
            labels: [],
            updatedAt: '2026-12-29T11:00:00Z'
          }
        ]
      })
    })
    const autoWithDiscoveryFailure = await listUnifiedTasks(failingDiscoveryDeps, {
      allSources: true
    })
    expect(autoWithDiscoveryFailure.items.map((item) => item.key)).toEqual(['#101'])
    expect(autoWithDiscoveryFailure.sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceId: 'plugin:runtime/discovery',
          status: 'error',
          message: expect.stringContaining('plugin runtime bootstrap failed')
        })
      ])
    )
    const explicitBuiltinWithDiscoveryFailure = await listUnifiedTasks(failingDiscoveryDeps, {
      source: 'github'
    })
    expect(explicitBuiltinWithDiscoveryFailure.items.map((item) => item.key)).toEqual(['#101'])
    await expect(listUnifiedTasks(failingDiscoveryDeps, { source: 'gongfeng' })).rejects.toThrow(
      /plugin runtime bootstrap failed/
    )

    // Linear workspace errors propagate into the source report instead of silently succeeding.
    const linearFailed = await listUnifiedTasks(
      createDeps({
        isLinearConnected: async () => true,
        listLinearIssues: async () => ({
          items: [],
          errors: [
            {
              workspaceId: 'ws-1',
              workspaceName: 'Acme',
              type: 'auth',
              message: 'token expired'
            }
          ]
        })
      }),
      { source: 'linear' }
    )
    expect(linearFailed.sources[0]).toMatchObject({
      sourceId: 'linear',
      status: 'error',
      message: 'Acme: token expired'
    })

    // UI-only plugins must not claim matchedRepoIds in tasks.sources when tasks.list queries GitHub.
    const uiOnlyGithubPlugin: PluginTaskSourceEntry = {
      sourceKey: 'plugin:acme.ui-gh/gh',
      pluginKey: 'acme.ui-gh',
      pluginSourceId: 'gh',
      title: 'UI-only GH',
      repoHosts: ['github.com'],
      hasWorker: false
    }
    const sourcesWithUiOnly = await listUnifiedTaskSources(
      createDeps({
        listRepos: () => [ghRepo],
        listPluginTaskSources: async () => [uiOnlyGithubPlugin]
      })
    )
    expect(sourcesWithUiOnly.sources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sourceId: 'github', matchedRepoIds: ['repo-gh'] }),
        expect.objectContaining({ sourceId: uiOnlyGithubPlugin.sourceKey, matchedRepoIds: [] })
      ])
    )

    // Case-sensitive SSH host paths keep their case even when the host process runs on Windows.
    const sshUpper = makeRepo({
      id: 'repo-ssh-upper',
      displayName: 'App',
      path: '/code/App',
      executionHostId: 'ssh:box-1'
    })
    const sshLower = makeRepo({
      id: 'repo-ssh-lower',
      displayName: 'app',
      path: '/code/app',
      executionHostId: 'ssh:box-1'
    })
    const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    try {
      const sshCwdScoped = await listUnifiedTaskSources(
        createDeps({ listRepos: () => [sshUpper, sshLower] }),
        { cwd: '/code/app/src', hostId: 'ssh:box-1' }
      )
      expect(sshCwdScoped.scopedRepoId).toBe('repo-ssh-lower')
      const sshRepoFlagScoped = await listUnifiedTaskSources(
        createDeps({ listRepos: () => [sshUpper, sshLower] }),
        { repo: '/code/app', hostId: 'ssh:box-1' }
      )
      expect(sshRepoFlagScoped.scopedRepoId).toBe('repo-ssh-lower')
    } finally {
      platformSpy.mockRestore()
    }

    // Expired deadline before fallback explicitly reports orphaned repos whose fallback was skipped.
    let fakeNow = 1_000
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => fakeNow)
    try {
      const expiredFallback = await listUnifiedTasks(
        createDeps({
          listRepos: () => [ghRepo],
          listPluginTaskSources: async () => [overlapPlugin],
          queryPluginTaskSource: async () => {
            fakeNow += 500
            return { status: 'unsupported', message: 'No handler' }
          }
        }),
        { allSources: true, timeoutMs: 100 }
      )
      expect(expiredFallback.sources).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            sourceId: 'plugin:runtime/fallback',
            status: 'error',
            repoIds: ['repo-gh'],
            message: expect.stringContaining('orca')
          })
        ])
      )
    } finally {
      nowSpy.mockRestore()
    }
  })
})
