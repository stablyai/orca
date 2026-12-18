// Perf contract (#63257): the Tasks page searched each local repo in its own gh process because batches were keyed by cwd.
import { resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { requestWorkItemSearch } from './work-item-search-batch'

const ghExecFileAsync = vi.hoisted(() =>
  vi.fn(async (_args: string[], options: { stdin: string }) => {
    const aliases = [...options.stdin.matchAll(/\b(r\d+): search/g)].map(([, alias]) => alias)
    const data = Object.fromEntries(aliases.map((alias) => [alias, { issueCount: 1 }]))
    return { stdout: JSON.stringify({ data: { ...data, rateLimit: { cost: 1 } } }), stderr: '' }
  })
)
vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', () => ({ ghExecFileAsync }))

afterEach(() => {
  vi.useRealTimers()
})

it('batches searches from different local repos of one gh config into one GraphQL call per 10', async () => {
  vi.useFakeTimers()
  const env = { ...process.env, GH_CONFIG_DIR: resolve('/gh-config'), PATH: resolve('/bin') }
  const search = (cwd: string, repo: string) =>
    requestWorkItemSearch<{ issueCount: number }>({
      search: `repo:fixture/${repo} is:issue is:open`,
      first: 1,
      selection: 'issueCount',
      options: { cwd, env },
      noCache: true
    })
  const searches = Promise.all([
    ...Array.from({ length: 12 }, (_, index) => search(`/work/repo-${index}`, `repo-${index}`)),
    // Another WSL distro runs another gh, so it must stay out of the native batches.
    search('//wsl.localhost/Ubuntu/home/me/wsl-repo', 'wsl-repo')
  ])
  await vi.runAllTimersAsync()
  await searches

  expect(ghExecFileAsync).toHaveBeenCalledTimes(3)
})
