import { expect, it, vi } from 'vitest'
import { updateIssue } from './issue-update'
import { updateIssueBySlug } from '../project-view/mutations'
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

it.each<[string, Parameters<typeof updateIssue>[2], string, string[] | null]>([
  [
    'gh before 2.88 rejects --duplicate-of',
    { stateReason: 'duplicate', duplicateOf: 3 },
    'unknown flag: --duplicate-of\n\nUsage:  gh issue close',
    ['stateReason=DUPLICATE', 'duplicateIssueId=I_3']
  ],
  [
    'gh before 2.16 rejects --reason',
    { stateReason: 'not_planned' },
    'unknown flag: --reason\n\nUsage:  gh issue close',
    ['issueId=I_7', 'stateReason=NOT_PLANNED']
  ],
  [
    'any other close failure',
    { stateReason: 'duplicate', duplicateOf: 3 },
    'HTTP 502: Bad Gateway',
    null
  ]
])(
  'runs the closeIssue mutation only when gh lacks --reason or --duplicate-of: %s',
  async (_label, update, stderr, mutationArgs) => {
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
      { state: 'closed', ...update },
      null,
      {},
      undefined,
      repository
    )

    expect(result.ok).toBe(mutationArgs !== null)
    expect(vi.mocked(ghExecFileAsync).mock.calls.slice(1).at(-1)?.[0]).toEqual(
      mutationArgs ? expect.arrayContaining(mutationArgs) : undefined
    )
  }
)

it('updates the close reason through closeIssue when project-view closes an already-closed issue', async () => {
  let storedReason = 'COMPLETED'
  vi.mocked(ghExecFileAsync)
    .mockReset()
    .mockImplementation(async (args) => {
      if (args[0] === 'issue' && args[1] === 'close') {
        return { stdout: '', stderr: '! Issue acme/project#7 (Bug) is already closed\n' }
      }
      if (args.includes('issueId=I_7')) {
        const reasonArg = args.find((arg) => arg.startsWith('stateReason='))
        if (reasonArg) {
          storedReason = reasonArg.slice('stateReason='.length)
        }
        return { stdout: '', stderr: '' }
      }
      return {
        stdout: JSON.stringify({ data: { repository: { issue: { id: 'I_7' } } } }),
        stderr: ''
      }
    })

  const result = await updateIssueBySlug({
    owner: 'acme',
    repo: 'project',
    number: 7,
    updates: { state: 'closed', stateReason: 'not_planned' }
  })

  expect(result).toEqual({ ok: true })
  expect(storedReason).toBe('NOT_PLANNED')
})
