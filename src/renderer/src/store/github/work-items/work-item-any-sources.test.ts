import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { githubTaskBinding } from '@/lib/work-items/github/github-task-observation'
import { getTaskPageRepoSourceContext } from '@/lib/work-items/task-repo-source-context'
import { workItemsCacheKey } from '../cache/cache-identity'
import type { WorkItemsCacheSources } from '../cache/cache-model'
import type { Repo } from '../../../../../shared/repository/repo-types'
import {
  getTaskSourceCacheScope,
  normalizeTaskSourceContext
} from '../../../../../shared/work-items/task-source-context'
import {
  CROSS_REPO_DISPLAY_LIMIT,
  getTaskPagePerRepoLimit,
  PER_REPO_FETCH_LIMIT
} from '../../../../../shared/work-items/work-item-pagination'

// Sources are repo-level, so the issue-source indicator may read them from the Tasks page's
// page-sized entry, but only from entries this repo row's own reads wrote.

const initial = useAppStore.getState()
const PAGE_LIMIT = getTaskPagePerRepoLimit(3, PER_REPO_FETCH_LIMIT, CROSS_REPO_DISPLAY_LIMIT)
const QUERY = 'is:open'
const SOURCES: WorkItemsCacheSources = {
  issues: { owner: 'acme', repo: 'widgets' },
  prs: { owner: 'fork', repo: 'widgets' }
}

afterEach(() => {
  useAppStore.setState(initial, true)
})

function repoOn(executionHostId: Repo['executionHostId']): Repo {
  return {
    id: 'repo-1',
    path: '/work/widgets',
    displayName: 'widgets',
    badgeColor: '#000',
    addedAt: 0,
    kind: 'git',
    executionHostId
  }
}

function seed(repo: Repo, cacheScope: string, binding: string): void {
  useAppStore.setState({
    repos: [repo],
    workItemsCache: {
      [workItemsCacheKey(repo.id, PAGE_LIMIT, QUERY, cacheScope, binding)]: {
        data: [],
        sourceBinding: binding,
        collection: { owner: 0, limit: PAGE_LIMIT, query: QUERY, cacheScope },
        fetchedAt: 1,
        sources: SOURCES
      }
    }
  })
}

function anySources(repo: Repo): WorkItemsCacheSources | null {
  return useAppStore
    .getState()
    .getWorkItemsAnySourcesForRepo(repo.id, PER_REPO_FETCH_LIMIT, repo.path)
}

function taskPageScope(repo: Repo): string {
  const source = getTaskPageRepoSourceContext(repo, 'github')
  if (!source) {
    throw new Error('fixture repo has no Tasks source')
  }
  return getTaskSourceCacheScope(source)
}

it('finds sources in the Tasks page entry for the same repo binding', () => {
  const repo = repoOn('local')
  seed(repo, taskPageScope(repo), githubTaskBinding(repo))

  expect(anySources(repo)).toBe(SOURCES)
})

it("ignores an entry in another host's bucket", () => {
  const repo = repoOn('local')
  seed(repo, 'ssh:build-box', githubTaskBinding(repo))

  expect(anySources(repo)).toBeNull()
})

it('ignores a task source that pinned another runtime repo under the same binding', () => {
  const repo = repoOn('runtime:env-1')
  const pinned = normalizeTaskSourceContext({
    provider: 'github',
    projectId: repo.id,
    hostId: 'runtime:env-1',
    repoId: 'runtime-repo-2'
  })
  if (!pinned) {
    throw new Error('fixture source did not normalize')
  }
  seed(repo, getTaskSourceCacheScope(pinned), githubTaskBinding(repo))

  expect(anySources(repo)).toBeNull()
})
