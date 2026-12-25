import { expect, it, vi } from 'vitest'
import { updateIssueBySlug } from './mutations'
import { updatePullRequestBySlug } from './pull-request-mutation'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'

vi.mock('../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: vi.fn()
}))

it.each([
  { name: 'an issue', update: updateIssueBySlug },
  { name: 'a pull request', update: updatePullRequestBySlug }
])('keeps what others wrote on $name since the edit started', async ({ update }) => {
  let onGitHub = '- [x] cart\r\n- [ ] total\r\n\r\nCause (ana): rounding.\r\n'
  vi.mocked(ghExecFileAsync).mockImplementation(async (args, options) => {
    if (args.includes('PATCH')) {
      onGitHub = JSON.parse(String(options?.stdin)).body
    }
    return { stdout: JSON.stringify({ body: onGitHub }), stderr: '' }
  })
  const result = await update({
    owner: 'acme',
    repo: 'project',
    number: 7,
    updates: { baseBody: '- [ ] cart\n- [ ] total', body: '- [ ] cart\n- [ ] total twice' }
  })
  const both = '- [x] cart\n- [ ] total twice\n\nCause (ana): rounding.'
  expect(onGitHub).toBe(both)
  expect(result).toMatchObject({ ok: true, body: both })
})
