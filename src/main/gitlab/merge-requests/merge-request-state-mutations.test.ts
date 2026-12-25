import { expect, it, vi } from 'vitest'
import { closeMR, mergeMR } from './merge-request-state-mutations'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'

vi.mock('../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: vi.fn(async () => ({ stdout: '', stderr: '' }))
}))
vi.mock('../../github/pull-requests/refresh/pr-mutation-review-invalidation', () => ({
  invalidateReviewLookupsAfterPRMutation: vi.fn()
}))

it('targets the project host for local repositories, not glab default host', async () => {
  await closeMR('/repo', 7, undefined, null, { host: 'gitlab.example.internal', path: 'grp/app' })

  const [args, options] = vi.mocked(glabExecFileAsync).mock.calls[0] ?? []
  expect(args).toEqual(['mr', 'close', '7', '-R', 'grp/app'])
  expect(options).toMatchObject({ cwd: '/repo', env: { GITLAB_HOST: 'gitlab.example.internal' } })
})

it.each(['Auto-merge enabled', 'Will auto-merge', 'Will merge when pipeline succeeds'])(
  'reports a merge glab only scheduled as auto-merge for %j',
  async (message) => {
    vi.mocked(glabExecFileAsync).mockResolvedValueOnce({ stdout: `✓ ${message}\n`, stderr: '' })

    expect(
      await mergeMR('/repo', 7, 'merge', undefined, null, { host: 'gitlab.com', path: 'grp/app' })
    ).toEqual({ ok: true, autoMerge: true })
  }
)

const REVIEWED_HEAD = '1111111111111111111111111111111111111111'
const PUSHED_HEAD = '2222222222222222222222222222222222222222'

it.each<['merge' | 'squash' | 'rebase', string[]]>([
  ['merge', ['--sha', REVIEWED_HEAD]],
  ['squash', ['--squash', '--sha', REVIEWED_HEAD]],
  ['rebase', ['--rebase']]
])('lands a %s only while the head is the one the caller reviewed', async (method, flags) => {
  const mergeWhileHeadIs = async (sha: string) => {
    const glab = vi.mocked(glabExecFileAsync).mockClear()
    glab.mockResolvedValueOnce({ stdout: JSON.stringify({ sha }), stderr: '' })
    const project = { host: 'gitlab.com', path: 'grp/app' }
    const result = await mergeMR('/repo', 7, method, undefined, null, project, REVIEWED_HEAD)
    return { ok: result.ok, writes: glab.mock.calls.map(([args]) => args).slice(1) }
  }

  expect(await mergeWhileHeadIs(PUSHED_HEAD)).toEqual({ ok: false, writes: [] })
  expect(await mergeWhileHeadIs(REVIEWED_HEAD)).toEqual({
    ok: true,
    writes: [['mr', 'merge', '7', '-R', 'grp/app', '--yes', ...flags]]
  })
})
