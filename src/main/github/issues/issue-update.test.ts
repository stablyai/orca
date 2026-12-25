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

it.each([
  [
    'gh before 2.88 rejects --duplicate-of',
    'unknown flag: --duplicate-of\n\nUsage:  gh issue close',
    true
  ],
  ['any other close failure', 'HTTP 502: Bad Gateway', false]
])(
  'runs the closeIssue mutation only when gh lacks --duplicate-of: %s',
  async (_label, stderr, ok) => {
    vi.mocked(ghExecFileAsync)
      .mockReset()
      .mockRejectedValueOnce(Object.assign(new Error('gh failed'), { stderr }))
      .mockResolvedValueOnce({
        stdout: JSON.stringify({
          data: { repository: { issue: { id: 'I_7' }, duplicate: { id: 'I_3' } } }
        }),
        stderr: ''
      })
      .mockResolvedValue({ stdout: '', stderr: '' })
    const repository = { owner: 'acme', repo: 'project', host: 'github.com' }

    const result = await updateIssue(
      '/repo',
      7,
      { state: 'closed', stateReason: 'duplicate', duplicateOf: 3 },
      null,
      {},
      undefined,
      repository
    )

    expect(result.ok).toBe(ok)
    expect(
      vi
        .mocked(ghExecFileAsync)
        .mock.calls.slice(1)
        .map(([args]) => args)
    ).toEqual(
      ok
        ? [
            expect.arrayContaining(['number=7', 'duplicateOf=3']),
            expect.arrayContaining(['stateReason=DUPLICATE', 'duplicateIssueId=I_3'])
          ]
        : []
    )
  }
)
