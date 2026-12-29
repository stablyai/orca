import { expect, it, vi } from 'vitest'
import { mergeDescriptionEdit } from '../work-items/description-merge'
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

it('keeps adjacent checklist updates on both sides of a locally edited line', async () => {
  const merged = await mergeDescriptionEdit(
    {
      baseBody: '- [x] tax\nToday\n- [ ] cart\n- [ ] total\n- [ ] tax',
      body: '- [x] tax\nToday\n- [ ] cart\n- [ ] verify total\n- [ ] tax'
    },
    '- [x] tax\nToday\n- [x] cart\n- [x] total\n- [x] tax'
  )
  expect(merged).toBe('- [x] tax\nToday\n- [x] cart\n- [ ] verify total\n- [x] tax')
})

it('does not repeat an item when they put another one in the place of a line we ticked', async () => {
  const merged = await mergeDescriptionEdit(
    { baseBody: '- [ ] a\n- [ ] b', body: '- [x] a\n- [ ] b' },
    '- [ ] T96\n- [ ] a T6'
  )
  expect(merged).toBe('- [x] a\n- [ ] b')
})

it('keeps their tick on a repeated item when both sides removed its twin', async () => {
  const merged = await mergeDescriptionEdit(
    {
      baseBody: '- [ ] a\n- [ ] c\n- [x] a\n- [x] c\n- [x] c',
      body: '- [x] a\n- [ ] c\n- [x] c'
    },
    '- [x] a\n- [ ] c\n- [ ] c'
  )
  expect(merged).toBe('- [x] a\n- [ ] c\n- [ ] c')
})
