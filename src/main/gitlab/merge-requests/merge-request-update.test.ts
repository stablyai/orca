import { expect, it, vi } from 'vitest'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import { updateMR } from './merge-request-update'

vi.mock('../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: vi.fn()
}))

it('keeps what others wrote in a description since the edit started', async () => {
  let onGitLab = '- [x] cart\n- [ ] total\n\nCause (ana): rounding.'
  vi.mocked(glabExecFileAsync).mockImplementation(async (args) => {
    if (args[0] === 'auth') {
      return { stdout: 'gitlab.com\n  ✓ Logged in to gitlab.com as dev (keyring)', stderr: '' }
    }
    if (args.includes('PUT')) {
      onGitLab = String(args.at(-1)).replace('description=', '')
    }
    return { stdout: JSON.stringify({ description: onGitLab }), stderr: '' }
  })

  const result = await updateMR(
    '/repo',
    7,
    { baseBody: '- [ ] cart\n- [ ] total', body: '- [ ] cart\n- [ ] total twice' },
    undefined,
    null,
    { host: 'gitlab.com', path: 'acme/project' }
  )

  expect(result).toEqual({ ok: true })
  expect(onGitLab).toBe('- [x] cart\n- [ ] total twice\n\nCause (ana): rounding.')
})
