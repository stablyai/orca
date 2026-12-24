import { expect, it, vi } from 'vitest'
import { updateIssue } from './issue-update'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'

vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: vi.fn()
}))

it('passes a label holding a comma or quote to gh as one CSV field', async () => {
  vi.mocked(ghExecFileAsync).mockResolvedValue({ stdout: '', stderr: '' })
  const repository = { owner: 'acme', repo: 'project', host: 'github.com' }

  await expect(
    updateIssue(
      '/repo',
      7,
      { addLabels: ['needs info, blocked', 'bug'], removeLabels: ['say "hi"'] },
      null,
      {},
      undefined,
      repository
    )
  ).resolves.toMatchObject({ ok: true })

  // gh reads --add-label/--remove-label as CSV, so an unquoted comma splits one label in two.
  expect(vi.mocked(ghExecFileAsync).mock.calls[0]?.[0]).toEqual([
    'issue',
    'edit',
    '7',
    '--repo',
    'acme/project',
    '--add-label',
    '"needs info, blocked"',
    '--add-label',
    'bug',
    '--remove-label',
    '"say ""hi"""'
  ])
})

it('classifies gh edit failures from stderr rather than argv embedded in err.message', async () => {
  const err = Object.assign(
    new Error(
      'Command failed: gh issue edit 7 --repo acme/project --title Fix rate limit bug\ngh: Internal Server Error (HTTP 500)'
    ),
    { stderr: 'gh: Internal Server Error (HTTP 500)\n', stdout: '' }
  )
  vi.mocked(ghExecFileAsync).mockRejectedValueOnce(err)
  const repository = { owner: 'acme', repo: 'project', host: 'github.com' }

  const result = await updateIssue(
    '/repo',
    7,
    { title: 'Fix rate limit bug' },
    null,
    {},
    undefined,
    repository
  )

  expect(result).toEqual({
    ok: false,
    error: 'Failed to update issue: gh: Internal Server Error (HTTP 500)',
    errorCode: 'issueUpdateFailed',
    errorDetail: 'gh: Internal Server Error (HTTP 500)'
  })
})

it('still classifies as rate_limited when stderr reports a rate limit', async () => {
  const err = Object.assign(
    new Error('Command failed: gh issue edit 7 --repo acme/project --title Bump'),
    { stderr: 'gh: API rate limit exceeded (HTTP 403)\n', stdout: '' }
  )
  vi.mocked(ghExecFileAsync).mockRejectedValueOnce(err)
  const repository = { owner: 'acme', repo: 'project', host: 'github.com' }

  const result = await updateIssue('/repo', 7, { title: 'Bump' }, null, {}, undefined, repository)

  expect(result).toEqual({
    ok: false,
    error: 'GitHub rate limit hit. Try again in a few minutes.',
    errorCode: 'github.rateLimited'
  })
})

it('falls back to err.message when stderr is whitespace-only', async () => {
  const err = Object.assign(new Error('gh exited unexpectedly'), { stderr: '   \n', stdout: '' })
  vi.mocked(ghExecFileAsync).mockRejectedValueOnce(err)
  const repository = { owner: 'acme', repo: 'project', host: 'github.com' }

  const result = await updateIssue('/repo', 7, { title: 'Bump' }, null, {}, undefined, repository)

  expect(result).toEqual({
    ok: false,
    error: 'Failed to update issue: gh exited unexpectedly',
    errorCode: 'issueUpdateFailed',
    errorDetail: 'gh exited unexpectedly'
  })
})
