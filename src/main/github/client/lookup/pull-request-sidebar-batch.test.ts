import { afterEach, expect, it, vi } from 'vitest'
import { withOperationSlot } from '../../execution/github-operation-slots'
import { readPRsTogether } from './pull-request-sidebar-batch'
import { readSharedPullRequestSidebarQuery } from './shared-pr-provider-reads'

vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: () => Promise.reject(new Error('offline'))
}))

afterEach(() => vi.useRealTimers())

// Rows holding every slot while they join another row's read would stop background refreshes for good.
it('settles a group whose rows all read the same pull request', async () => {
  vi.useFakeTimers()
  const repository = { host: 'github.com', owner: 'example', repo: 'orca' }
  let settled = 0
  const row = () =>
    withOperationSlot('group', () =>
      readSharedPullRequestSidebarQuery(repository, 12, { cwd: '/repo' }, 'scope')
    ).then(
      () => {},
      () => {
        settled += 1
      }
    )
  void readPRsTogether([row, row, row, row])
  await vi.advanceTimersByTimeAsync(10_000)
  expect(settled).toBe(4)
})
