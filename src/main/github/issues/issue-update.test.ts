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

it('never drops description text that others wrote since the edit started', async () => {
  let onGitHub = ''
  vi.mocked(ghExecFileAsync).mockImplementation(async (args, options) => {
    if (args.includes('PATCH')) {
      onGitHub = JSON.parse(String(options?.stdin)).body
    }
    return { stdout: JSON.stringify({ body: onGitHub }), stderr: '' }
  })
  const repository = { owner: 'acme', repo: 'project', host: 'github.com' }
  const save = (baseBody: string, body: string) =>
    updateIssue('/repo', 7, { body, baseBody }, null, {}, undefined, repository)

  onGitHub = '- [x] cart\r\n- [ ] total\r\n\r\nCause (ana): rounding.\r\n'
  const both = '- [x] cart\n- [ ] total twice\n\nCause (ana): rounding.'
  const merged = await save('- [ ] cart\r\n- [ ] total\r\n', '- [ ] cart\n- [ ] total twice')
  expect(onGitHub).toBe(both)
  expect(merged).toMatchObject({ ok: true, body: both })

  onGitHub = 'Steps by ana'
  const refused = await save('Steps', 'Steps by me')
  expect(onGitHub).toBe('Steps by ana')
  expect(refused).toMatchObject({ ok: false, currentBody: 'Steps by ana' })

  // Having seen the newer text, a second save replaces it on purpose.
  await expect(save('Steps by ana', 'Steps by me')).resolves.toMatchObject({ ok: true })
  expect(onGitHub).toBe('Steps by me')
})
