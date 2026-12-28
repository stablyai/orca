import { expect, test, vi } from 'vitest'
import { createExceptionOutcome } from './pull-request-create-outcome'
import { readBranchIsEmpty } from './checks-panel-review-creation'

const mocks = vi.hoisted(() => ({ compare: vi.fn(), search: vi.fn() }))
const copy = { worktreeId: 'repo1::/wt', hostId: 'local', transport: { kind: 'local' } }
vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => ({ gitBranchCompareSummaryByWorktree: {} }) }
}))
vi.mock('@/lib/workspace/ownership/worktree-git-copy', () => ({
  resolveWorktreeGitCopyNow: () => copy
}))
vi.mock('@/runtime/source-control/git/runtime-git-diff-client', () => ({
  getRuntimeGitBranchCompare: (...a: unknown[]) => mocks.compare(...a)
}))
vi.mock('@/runtime/source-control/references/runtime-repo-client', () => ({
  searchRuntimeRepoBaseRefDetails: (...a: unknown[]) => mocks.search(...a)
}))

const res = (status: string, headOid: string, commitsAhead?: number, errorMessage?: string) => ({
  summary: { status, headOid, commitsAhead, errorMessage }
})
const read = (oid: string, base: string) => readBranchIsEmpty('repo1::/wt', '/wt', oid, base, true)

test('readBranchIsEmpty resolves custom-remote bases, classifies missing base, and stops on git errors', async () => {
  const row = { refName: 'refs/remotes/github/ghonly', localBranchName: 'ghonly' }
  mocks.search.mockResolvedValue([row])
  const run = (oid: string, ahead: number) => {
    mocks.compare.mockImplementation(async (_c: unknown, ref: string) =>
      ref === row.refName ? res('ready', oid, ahead) : res('invalid-base', oid)
    )
    return read(oid, 'ghonly')
  }
  await expect(run('h1', 2)).resolves.toBe(false)
  await expect(run('h2', 0)).resolves.toBe(true)
  mocks.search.mockResolvedValue([])
  mocks.compare.mockResolvedValue(res('invalid-base', 'h3'))
  const err = await read('h3', 'nope').catch((e) => e)
  expect(err).toMatchObject({ message: 'Base ref nope could not be resolved in this repository.' })
  expect(createExceptionOutcome(err)).toBe('base_missing')
  mocks.search.mockClear()
  mocks.compare.mockResolvedValue(res('error', 'h4', undefined, 'git boom'))
  await expect(read('h4', 'ghonly')).rejects.toThrow('git boom')
  expect(mocks.search).not.toHaveBeenCalled()
})
