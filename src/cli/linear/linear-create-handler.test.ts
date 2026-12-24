import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OMITTED_LABELS_RETRY_REQUEST } from '../../shared/linear/linear-create-retry.test-fixture'
import { parseArgs } from '../arguments/args'
import type { HandlerContext } from '../dispatch/dispatch'
import { LINEAR_HANDLERS } from './linear'
import { buildLinearCreateRequest } from './linear-create-request'

const result = {
  issue: {
    id: 'issue-1',
    identifier: 'ENG-1',
    title: 'Title',
    url: 'https://linear.app/acme/issue/ENG-1',
    team: { id: 'team-1', key: 'ENG', name: 'Engineering' },
    state: null,
    parent: null
  },
  meta: { workspaceId: 'workspace-1', writeId: 'write-1', deduplicated: false }
}

function createHarness(flags: [string, string | boolean][] | Map<string, string | boolean>) {
  const call = vi.fn(async (..._args: unknown[]) => ({ id: '1', ok: true as const, result }))
  const handler = LINEAR_HANDLERS['linear create']
  if (!handler) {
    throw new Error('linear create handler is not registered')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only call/isRemote are read by the handler.
  const client = { call, isRemote: false } as unknown as HandlerContext['client']
  const flagMap = flags instanceof Map ? flags : new Map(flags)
  return { call, run: () => handler({ flags: flagMap, client, cwd: '/repo', json: true }) }
}

describe('linear create null clears', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  it('sends literal null clears for project, assignee, estimate, and due date', async () => {
    const { call, run } = createHarness([
      ['title', 'Title'],
      ['project', 'null'],
      ['assignee', 'null'],
      ['estimate', 'null'],
      ['due-date', 'null']
    ])

    await run()

    expect(call).toHaveBeenCalledWith(
      'linear.issueCreate',
      expect.objectContaining({
        projectInput: null,
        assignee: null,
        estimate: null,
        dueDate: null
      }),
      expect.anything()
    )
  })

  it('leaves clearable fields undefined when their flags are omitted', async () => {
    const { call, run } = createHarness([['title', 'Title']])

    await run()

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mock boundary; the recorded shape is produced by the code under test and only read here.
    const request = call.mock.calls[0]?.[1] as Record<string, unknown>
    expect(request.projectInput).toBeUndefined()
    expect(request.assignee).toBeUndefined()
    expect(request.estimate).toBeUndefined()
    expect(request.dueDate).toBeUndefined()
  })

  it('passes selectors and values through when they are not null', async () => {
    const { call, run } = createHarness([
      ['title', 'Title'],
      ['project', 'Launch'],
      ['assignee', 'me'],
      ['estimate', '3'],
      ['due-date', '2026-01-31']
    ])

    await run()

    expect(call).toHaveBeenCalledWith(
      'linear.issueCreate',
      expect.objectContaining({
        projectInput: 'Launch',
        assignee: 'me',
        estimate: 3,
        dueDate: '2026-01-31'
      }),
      expect.anything()
    )
  })

  it('sends an explicit empty body from --body= and omits an absent body', async () => {
    const parsed = parseArgs(['linear', 'create', '--title', 'Title', '--body='])
    const empty = createHarness(parsed.flags)

    await empty.run()

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mock boundary; the recorded shape is produced by the code under test and only read here.
    const emptyRequest = empty.call.mock.calls[0]?.[1] as Record<string, unknown>
    expect(emptyRequest.body).toBe('')

    const omitted = createHarness([['title', 'Title']])
    await omitted.run()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mock boundary; the recorded shape is produced by the code under test and only read here.
    const omittedRequest = omitted.call.mock.calls[0]?.[1] as Record<string, unknown>
    expect(omittedRequest).not.toHaveProperty('body')
  })

  it('leaves labels undefined when --label is omitted', async () => {
    const omitted = createHarness([['title', 'Title']])

    await omitted.run()

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mock boundary; the recorded shape is produced by the code under test and only read here.
    const request = omitted.call.mock.calls[0]?.[1] as Record<string, unknown>
    expect(request.labels).toBeUndefined()
  })

  it('sends an explicit empty label set from --no-labels and skips the default template', async () => {
    const parsed = parseArgs(['linear', 'create', '--title', 'Title', '--no-labels'])
    const empty = createHarness(parsed.flags)

    await empty.run()

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test mock boundary; the recorded shape is produced by the code under test and only read here.
    const request = empty.call.mock.calls[0]?.[1] as Record<string, unknown>
    expect(request.labels).toEqual([])
    // Linear merges template labels into supplied labels, so no-labels must also skip the template.
    expect(request.useDefaultTemplate).toBe(false)
  })

  it('rejects --no-labels together with --template', async () => {
    const { call, run } = createHarness([
      ['title', 'Title'],
      ['template', 'template-1'],
      ['no-labels', true]
    ])

    await expect(run()).rejects.toThrow('Use either --template or --no-labels, not both')
    expect(call).not.toHaveBeenCalled()
  })

  it('rejects a blank --label instead of reading it as an empty label set', async () => {
    const parsed = parseArgs(['linear', 'create', '--title', 'Title', '--label='])
    const blank = createHarness(parsed.flags)

    await expect(blank.run()).rejects.toThrow('Missing value for --label')
    expect(blank.call).not.toHaveBeenCalled()
  })

  it('rejects --label together with --no-labels', async () => {
    const { call, run } = createHarness([
      ['title', 'Title'],
      ['label', 'Bug'],
      ['no-labels', true]
    ])

    await expect(run()).rejects.toThrow('Use either --label or --no-labels, not both')
    expect(call).not.toHaveBeenCalled()
  })

  it('rejects a blank project instead of reading it as omitted or cleared', async () => {
    const { run } = createHarness([
      ['title', 'Title'],
      ['project', '   ']
    ])

    await expect(run()).rejects.toThrow('Missing value for --project')
  })
})

describe('linear create retry request', () => {
  it('omits labels when retrying with templates opted out', async () => {
    const parsed = parseArgs([
      'linear',
      'create',
      '--title',
      'Title',
      '--no-default-template',
      '--write-id',
      '11111111-1111-4111-8111-111111111111'
    ])

    await expect(buildLinearCreateRequest(parsed.flags, '/repo', false)).resolves.toEqual({
      ...OMITTED_LABELS_RETRY_REQUEST,
      context: expect.anything()
    })
  })
})
