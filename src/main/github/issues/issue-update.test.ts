import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { updateIssue } from './issue-update'
import { updateIssueBySlug } from '../project-view/mutations'
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { resolveGitHubTaskCacheAccountScope } from '../work-item-cache/github-task-cache-scope'
import {
  _setGitHubTaskCacheStoreForTests,
  GitHubTaskCacheStore
} from '../work-item-cache/github-task-cache-store'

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
  ['gh: Too Many Requests (HTTP 429)', 'GitHub rate limit hit. Try again in a few minutes.'],
  [
    'gh: You have triggered an abuse detection mechanism. (HTTP 403)',
    'GitHub rate limit hit. Try again in a few minutes.'
  ],
  ['error connecting to api.github.com', 'Network error — check your connection.'],
  ['gh: HTTP 504: 504 Gateway Timeout', 'Network error — check your connection.'],
  [
    'Post "https://api.github.com/graphql": read tcp 10.0.0.2:51000->140.82.112.6:443: read: network is down',
    'Network error — check your connection.'
  ],
  [
    'gh: could not edit acme/network-sdk#7: state locked',
    'Failed to update issue: gh: could not edit acme/network-sdk#7: state locked'
  ],
  ['gh: FileNotFoundError in title', 'Failed to update issue: gh: FileNotFoundError in title']
])('reads the gh failure "%s"', async (stderr, error) => {
  vi.mocked(ghExecFileAsync).mockReset().mockRejectedValue(new Error(stderr))
  const repository = { owner: 'acme', repo: 'project', host: 'github.com' }

  await expect(
    updateIssue('/repo', 7, { addLabels: ['bug'] }, null, {}, undefined, repository)
  ).resolves.toMatchObject({ ok: false, error })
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
      name: 'adds their paragraph once when ours holds it and goes on',
      base: 'Steps',
      theirs: 'Steps\nby ana',
      mine: 'Steps\nby ana\nmore',
      saved: 'Steps\nby ana\nmore'
    },
    {
      name: 'adds their paragraph once when ours holds it and changes the line after it',
      base: 'A\n\nEnd',
      theirs: 'A\n\nby ana\n\nEnd',
      mine: 'A\n\nby ana\n\nEnd2',
      saved: 'A\n\nby ana\n\nEnd2'
    },
    {
      name: 'adds our line once when theirs holds it and goes on',
      base: 'Steps',
      theirs: 'Steps\nsame\nby ana',
      mine: 'Steps\nsame',
      saved: 'Steps\nsame\nby ana'
    },
    {
      name: 'keeps our note under one checkbox when they add the same note under the next',
      base: '- [ ] Linux\n- [ ] Mac\n- [ ] Windows',
      theirs: '- [ ] Linux\n- [x] Mac\n  - passed\n- [ ] Windows',
      mine: '- [ ] Linux\n  - passed\n- [ ] Mac\n- [ ] Windows',
      saved: '- [ ] Linux\n  - passed\n- [x] Mac\n  - passed\n- [ ] Windows'
    },
    {
      name: 'keeps both boxes they ticked when we add a line between them',
      base: '- [ ] A\n- [ ] B\nC',
      theirs: '- [x] A\n- [x] B2\nC',
      mine: '- [ ] A\n  - by me\n- [ ] B\nC',
      saved: '- [x] A\n  - by me\n- [x] B2\nC'
    },
    {
      name: 'keeps every step when they swap two and we reword one',
      base: '1. Open Orca\n2. Click Save\n3. See error',
      theirs: '1. Click Save\n2. Open Orca\n3. See error',
      mine: '1. Open Orca\n2. Click Save twice\n3. See error',
      saved: '1. Open Orca\n2. Click Save twice\n3. See error'
    },
    {
      name: 'keeps our note when they add the same note under an item above it',
      base: '- [ ] Linux\n- [ ] Windows',
      theirs: '- [x] Mac\n  - passed\n- [x] Linux\n- [ ] Windows',
      mine: '- [ ] Linux\n  - passed\n- [ ] Windows',
      saved: '- [x] Mac\n  - passed\n- [x] Linux\n  - passed\n- [ ] Windows'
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
      name: 'keeps the Markdown line break of a line that becomes our last one',
      base: 'A\nB  \nC',
      theirs: 'A\nB  \nC\nD',
      mine: 'A\nB  ',
      saved: 'A\nB  \nD'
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
    },
    {
      name: 'keeps a code block closed when both changed its line and they changed its fence',
      base: 'Log\n```\nfoo\n```\nEnd',
      theirs: 'Log\n```ts\nfoo by ana\n```\nEnd',
      mine: 'Log\n```\nfoo2\n```\nEnd',
      saved: 'Log\n```\nfoo2\n```\nEnd'
    },
    {
      name: 'writes a line both changed once when they also removed the blank line before it',
      base: '## Bug\n\nIt fails.\n\n## Fix\n\nnone',
      theirs: '## Bug\nIt fails on logout.\n\n## Fix\n\nnone',
      mine: '## Bug\n\nIt fails on login.\n\n## Fix\n\nnone',
      saved: '## Bug\n\nIt fails on login.\n\n## Fix\n\nnone'
    },
    {
      name: 'keeps the fences of a code block they added when both deleted another one',
      base: 'Log\n```\npaste\n```\nEnd\nFix\nnone',
      theirs: 'Log\nEnd\nFix\n```\nnew\n```\nnone',
      mine: 'Log\nEnd\nFix\nnone',
      saved: 'Log\nEnd\nFix\n```\nnew\n```\nnone'
    },
    {
      name: 'keeps a code block they moved in one place when we edit it',
      base: 'Log\n```\nfoo\n```\na\nb\nc\nd',
      theirs: 'Log\na\nb\nc\nd\n```\nfoo\n```',
      mine: 'Log\n```\nfoo2\n```\na\nb\nc\nd',
      saved: 'Log\n```\nfoo2\n```\na\nb\nc\nd'
    },
    {
      name: 'keeps a code block they added closed when we deleted the one after it',
      base: 'Log\n\n```\nfoo\n```\n\nEnd',
      theirs: 'Log\n\n```ts\nnew\n```\n\n```\nfoo\n```\n\nEnd',
      mine: 'Log\n\nEnd',
      saved: 'Log\n\n```ts\nnew\n```\n\nEnd'
    },
    {
      name: 'keeps a code block they added between two when we deleted the second',
      base: 'a\n```\n1\n```\n\n```\n2\n```\n\nb',
      theirs: 'a\n```\n1\n```\n\n```\nnew\n```\n\n```\n2\n```\n\nb',
      mine: 'a\n```\n1\n```\n\nb',
      saved: 'a\n```\n1\n```\n\n```\nnew\n```\n\nb'
    },
    {
      name: 'keeps a code block they added after a blank line when we deleted the one before it',
      base: '```\n1\n```\n\n```\n2\n```',
      theirs: '```\n1\n```\n\n\n```\nnew\n```\n\n```\n2\n```',
      mine: '```\n2\n```',
      saved: '\n```\nnew\n```\n\n```\n2\n```'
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
      name: 'never reached GitHub, where others wrote elsewhere',
      base: 'Steps\nEnd',
      failed: ['Steps 2\nEnd'],
      theirs: 'Steps\nEnd\nby ana',
      mine: 'Steps 3\nEnd',
      saved: 'Steps 3\nEnd\nby ana'
    },
    {
      name: 'removes a line that an earlier failed save did write',
      base: 'Steps\nEnd',
      failed: ['Steps\nA\nsecret\nEnd', 'Steps\nA\nEnd'],
      theirs: 'Steps\nA\nsecret\nEnd',
      mine: 'Steps\nA\nEnd'
    }
  ])('writes our text once when a retry $name', async ({ base, failed, theirs, mine, saved }) => {
    onGitHub = theirs
    const updates = { body: mine, baseBody: base ?? 'Steps', unconfirmedBodies: failed }
    await updateIssue('/repo', 7, updates, null, {}, undefined, repository)
    expect(onGitHub).toBe(saved ?? mine)
  })

  const long = (text: string): string => Array.from({ length: 201 }, () => text).join('\n')
  it.each([
    {
      name: 'others changed what a failed save may have written, and we removed the rest of it',
      base: 'Steps',
      failed: ['Steps\nA\nB'],
      theirs: 'Steps\nA2\nB',
      mine: 'Steps\nA'
    },
    {
      name: 'others wrote where a failed save added a line',
      base: 'Steps',
      failed: ['Steps\nA'],
      theirs: 'Steps\nby ana',
      mine: 'Steps\nA\nB'
    },
    {
      name: 'others changed a line that a failed save deleted',
      base: 'Steps\n- [ ] a\nEnd',
      failed: ['Steps\nEnd'],
      theirs: 'Steps\n- [x] a\nEnd',
      mine: 'Steps\nEnd'
    },
    {
      name: 'our edit is too long to compare',
      base: 'Steps',
      theirs: 'Steps\nby ana',
      mine: long('mine')
    },
    {
      name: 'their edit is too long to compare',
      base: 'Steps',
      theirs: long('by ana'),
      mine: 'Steps\nA'
    }
  ])('changes nothing on GitHub when $name', async ({ base, failed, theirs, mine }) => {
    onGitHub = theirs
    const updates = { title: 'New', body: mine, baseBody: base, unconfirmedBodies: failed }
    const result = await updateIssue('/repo', 7, updates, null, {}, undefined, repository)
    expect(result).toMatchObject({ ok: false, bodyNotSent: true })
    expect(onGitHub).toBe(theirs)
    expect(ghExecFileAsync).toHaveBeenCalledTimes(1)
  })

  it('reads nothing first for a client that sends no starting text', async () => {
    onGitHub = 'by ana'
    await updateIssue('/repo', 7, { body: 'by me' }, null, {}, undefined, repository)
    expect(onGitHub).toBe('by me')
    expect(ghExecFileAsync).toHaveBeenCalledTimes(1)
  })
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

it('invalidates the GitHub task cache even when a partial update fails after reopening (r5109006597)', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-issue-update-cache-'))
  const ghAccount = { host: 'github.com', user: 'alice' }
  const repository = { owner: 'acme', repo: 'project', host: 'github.com' }
  const store = new GitHubTaskCacheStore({
    filePath: join(dir, 'github-tasks-cache-v1.json'),
    ttlMs: 60_000
  })
  _setGitHubTaskCacheStoreForTests(store)
  try {
    const scope = (await resolveGitHubTaskCacheAccountScope({ host: 'github.com', ghAccount }))!
    await store.write(
      { accountScope: scope, ownerRepo: repository, state: 'closed' },
      [
        {
          id: 'issue:7',
          type: 'issue',
          number: 7,
          title: 'Old closed title',
          state: 'closed',
          url: 'https://github.com/acme/project/issues/7',
          labels: [],
          updatedAt: '2026-12-30T00:00:00Z',
          author: 'alice'
        }
      ],
      { complete: true, persistImmediately: true }
    )

    vi.mocked(ghExecFileAsync)
      .mockReset()
      .mockResolvedValueOnce({ stdout: '', stderr: '' }) // reopen succeeds
      .mockRejectedValueOnce(new Error('gh: could not edit acme/project#7: title rejected'))

    const result = await updateIssue(
      '/repo',
      7,
      { state: 'open', title: 'Updated title' },
      null,
      { ghAccount },
      undefined,
      repository
    )
    expect(result.ok).toBe(false)
    await store.flush()
    expect(
      await store.read({ accountScope: scope, ownerRepo: repository, state: 'closed' })
    ).toEqual({ status: 'miss', reason: 'absent' })
  } finally {
    _setGitHubTaskCacheStoreForTests(null)
    await rm(dir, { recursive: true, force: true })
  }
})
