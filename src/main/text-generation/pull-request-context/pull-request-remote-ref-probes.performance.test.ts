import { expect, it, vi } from 'vitest'
import { getPullRequestRemoteRefState } from './pull-request-remote-ref-probes'

// PR #54927 admitted literal bases here. Matching tracking refs must not reorder remotes per result.
it.each([50, 500])(
  'preserves matching refs without sorting %i remote names',
  async (remoteCount) => {
    const remotes = Array.from({ length: remoteCount }, (_, index) => `forge-${index}`)
    const branch = 'origin/feature/HEAD'
    const tracking = remotes.map((remote) => `${remote}/${branch}`)
    const listing = tracking.map((ref) => `refs/remotes/${ref}`).join('\n')
    const sort = vi.spyOn(Array.prototype, 'sort')
    try {
      const state = await getPullRequestRemoteRefState(
        async ([command]) => ({ stdout: command === 'remote' ? remotes.join('\n') : listing }),
        branch,
        10 * 1024 * 1024,
        true
      )
      const remoteSorts = sort.mock.contexts.filter(
        (values: unknown) =>
          Array.isArray(values) && values.length === remoteCount && values.includes('forge-0')
      )
      expect(state.refs).toEqual(tracking)
      expect(remoteSorts).toHaveLength(0)
    } finally {
      sort.mockRestore()
    }
  }
)

it.each([
  ['archive/team', ''],
  ['archive\narchive/team', 'refs/remotes/archive/team/topic']
])('rejects a literal suffix that is actually a different branch on %s', async (remotes, exact) => {
  const output: Record<string, string> = {
    remote: remotes,
    'for-each-ref': exact,
    'show-ref': `${'a'.repeat(40)} refs/remotes/archive/team/topic`
  }
  const state = await getPullRequestRemoteRefState(
    async ([command]) => ({ stdout: output[command] ?? '' }),
    'team/topic',
    10 * 1024 * 1024,
    true
  )

  expect(state.refs).toEqual([])
})
