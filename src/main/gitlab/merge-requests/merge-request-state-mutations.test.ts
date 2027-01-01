import { beforeEach, expect, it, vi } from 'vitest'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import { _resetKnownHostsCache } from '../projects/gitlab-known-host-probe'
import { mergeMR } from './merge-request-state-mutations'

vi.mock('../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: vi.fn()
}))

const REVIEWED = 'a'.repeat(40)
const PUSHED_LATER = 'b'.repeat(40)
const server: { head: string; merged: string | null } = { head: REVIEWED, merged: null }

beforeEach(() => {
  _resetKnownHostsCache()
  server.merged = null
  vi.mocked(glabExecFileAsync).mockImplementation(async (args) => {
    if (args[0] === 'mr' && args[1] === 'merge') {
      server.merged = server.head
    }
    if (args[0] === 'auth') {
      return { stdout: 'gitlab.com:\n', stderr: '' }
    }
    const reply = args.at(-1) === 'projects/team%2Fapp/merge_requests/7' ? { sha: server.head } : {}
    return { stdout: JSON.stringify(reply), stderr: '' }
  })
})

const rebaseAndMerge = () =>
  mergeMR('/repo', 7, 'rebase', undefined, null, { host: 'gitlab.com', path: 'team/app' }, REVIEWED)

it('does not rebase and merge commits pushed after the review', async () => {
  server.head = PUSHED_LATER
  expect(await rebaseAndMerge()).toEqual({
    ok: false,
    error:
      'This merge request changed since you loaded it. Refresh and review the latest commits before merging.'
  })
  expect(server.merged).toBeNull()

  server.head = REVIEWED
  expect(await rebaseAndMerge()).toEqual({ ok: true })
  expect(server.merged).toBe(REVIEWED)
})
