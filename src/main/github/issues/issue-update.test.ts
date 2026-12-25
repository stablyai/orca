import { beforeEach, describe, expect, it, vi } from 'vitest'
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

describe('saving a description others edited meanwhile', () => {
  const repository = { owner: 'acme', repo: 'project', host: 'github.com' }
  let onGitHub = ''

  beforeEach(() => {
    vi.mocked(ghExecFileAsync)
      .mockReset()
      .mockImplementation(async (args, options) => {
        if (args.includes('PATCH')) {
          onGitHub = JSON.parse(String(options?.stdin)).body
        }
        return { stdout: JSON.stringify({ body: onGitHub }), stderr: '' }
      })
  })

  it.each([
    {
      name: 'keeps a ticked box and a paragraph beside our own line',
      base: '- [ ] cart\r\n- [ ] total\r\n',
      theirs: '- [x] cart\r\n- [ ] total\r\n\r\nCause (ana): rounding.\r\n',
      mine: '- [ ] cart\n- [ ] total twice',
      saved: '- [x] cart\n- [ ] total twice\n\nCause (ana): rounding.'
    },
    {
      name: 'keeps both when both add at the end',
      base: 'Steps',
      theirs: 'Steps\n\nby ana',
      mine: 'Steps\n\nby me',
      saved: 'Steps\n\nby ana\n\nby me'
    },
    {
      name: 'keeps both when the description was empty',
      base: '',
      theirs: 'by ana',
      mine: 'by me',
      saved: 'by ana\nby me'
    },
    {
      name: 'adds the same text once',
      base: 'Steps',
      theirs: 'Steps\nsame\nby ana',
      mine: 'Steps\nsame\nby ana',
      saved: 'Steps\nsame\nby ana'
    },
    {
      name: 'writes ours on a line both changed, and keeps the rest of theirs',
      base: 'Title\nSteps\nEnd',
      theirs: 'Title\nSteps by ana\nEnd\nCause',
      mine: 'Title\nSteps by me\nEnd',
      saved: 'Title\nSteps by me\nEnd\nCause'
    },
    {
      name: 'writes ours unchanged when only line endings differ',
      base: 'Steps\nEnd',
      theirs: 'Steps\r\nEnd\r\n',
      mine: 'Steps\nEnd  \n',
      saved: 'Steps\nEnd  \n'
    },
    {
      name: 'keeps a line they moved in one place when we edit it',
      base: '- [ ] a\n- [ ] b\n- [ ] c',
      theirs: '- [ ] b\n- [ ] c\n- [ ] a',
      mine: '- [ ] a (urgent)\n- [ ] b\n- [ ] c',
      saved: '- [ ] a (urgent)\n- [ ] b\n- [ ] c'
    },
    {
      name: 'does not bring back a line they moved when we delete it',
      base: 'a\nb\nc',
      theirs: 'b\nc\na',
      mine: 'b\nc',
      saved: 'b\nc'
    },
    {
      name: 'keeps their new copy of a line both moved',
      base: 'a\nb\nc',
      theirs: 'b\nc\na\na',
      mine: 'b\na\nc',
      saved: 'b\na\nc\na'
    }
  ])('$name', async ({ base, theirs, mine, saved }) => {
    onGitHub = theirs
    const updates = { body: mine, baseBody: base }
    const result = await updateIssue('/repo', 7, updates, null, {}, undefined, repository)
    expect(onGitHub).toBe(saved)
    expect(result).toMatchObject({ ok: true, ...(saved === mine ? {} : { body: saved }) })
  })

  it.each([
    { name: 'adds a line', failed: ['Steps\nA'], theirs: 'Steps\nA', mine: 'Steps\nA\nB' },
    { name: 'rewords it', failed: ['Steps\nA'], theirs: 'Steps\nA', mine: 'Steps\nA2' },
    { name: 'shortens it', failed: ['Steps\nA\nB'], theirs: 'Steps\nA\nB', mine: 'Steps\nA' },
    {
      name: 'follows a second failure that did not reach GitHub',
      failed: ['Steps\nA', 'Steps\nA2'],
      theirs: 'Steps\nA',
      mine: 'Steps\nA3'
    },
    {
      name: 'was saved together with what others wrote',
      failed: ['Steps\nA'],
      theirs: 'Steps\nby ana\nA',
      mine: 'Steps\nA2',
      saved: 'Steps\nby ana\nA2'
    },
    {
      name: 'never reached GitHub, where others wrote',
      failed: ['Steps\nA'],
      theirs: 'Steps\nby ana',
      mine: 'Steps\nA\nB',
      saved: 'Steps\nby ana\nA\nB'
    }
  ])('writes our text once when a retry $name', async ({ failed, theirs, mine, saved }) => {
    onGitHub = theirs
    const updates = { body: mine, baseBody: 'Steps', unconfirmedBodies: failed }
    await updateIssue('/repo', 7, updates, null, {}, undefined, repository)
    expect(onGitHub).toBe(saved ?? mine)
  })

  it('reads nothing first for a client that sends no starting text', async () => {
    onGitHub = 'by ana'
    await updateIssue('/repo', 7, { body: 'by me' }, null, {}, undefined, repository)
    expect(onGitHub).toBe('by me')
    expect(ghExecFileAsync).toHaveBeenCalledTimes(1)
  })
})
