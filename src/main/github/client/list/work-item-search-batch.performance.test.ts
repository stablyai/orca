// Perf contract (#63257): the Tasks page searched each local repo in its own gh process because batches were keyed by cwd.
import { resolve } from 'node:path'
import { expect, it } from 'vitest'
import { api } from '../../work-items/work-item-search-test-harness'
import { requestWorkItemSearch } from './work-item-search-batch'

it('batches searches from different local repos of one gh config into one GraphQL call per 10', async () => {
  const env = { ...process.env, GH_CONFIG_DIR: resolve('/gh-config') }
  const search = (cwd: string, repo: string) =>
    requestWorkItemSearch<{ issueCount: number }>({
      search: `repo:fixture/${repo} is:issue is:open`,
      first: 1,
      selection: 'issueCount',
      options: { cwd, env },
      noCache: true
    })
  await Promise.all([
    ...Array.from({ length: 12 }, (_, index) => search(`/work/repo-${index}`, `repo-${index}`)),
    // Another WSL distro runs another gh, so it must stay out of the native batches.
    search('//wsl.localhost/Ubuntu/home/me/wsl-repo', 'wsl-repo')
  ])

  expect(api.graphqlCalls).toBe(3)
})
