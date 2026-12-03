import { afterEach, expect, it, vi } from 'vitest'
import { main } from '../../../../src/cli/index'
import { RuntimeClientError } from '../../../../src/cli/runtime/connection/types'
import { RuntimeLinearCommands } from '../../../../src/main/runtime/integrations/linear/runtime-linear-connection-commands'
import { LINEAR_AGENT_ACCESS_METHODS } from '../../../../src/main/runtime/rpc/methods/integrations/linear/linear-agent-access'
import { LINEAR_MCP_ISSUE_LIST_METHOD } from '../../../../src/main/runtime/rpc/methods/integrations/linear/linear-issue-list-method'
import type { OrcaRuntimeService } from '../../../../src/main/runtime/orca-runtime'
import type { RpcMethod } from '../../../../src/main/runtime/rpc/core'
import { createLinearClient } from '../../../../src/main/linear/requests/linear-sdk'
import type { BotWriteTurn } from '../../../../src/main/bots/bot-owner-writes'

const { workspace, readWorkspaces, loadCredential, callRuntime, readBotWriteTurn } = vi.hoisted(
  () => ({
    workspace: {
      id: 'workspace',
      organizationName: 'Example',
      organizationUrlKey: 'example',
      email: ''
    },
    readWorkspaces: vi.fn(),
    loadCredential: vi.fn(),
    callRuntime: vi.fn(),
    readBotWriteTurn: vi.fn<() => Promise<BotWriteTurn | null>>()
  })
)

vi.mock('../../../../src/cli/runtime/client.js', () => ({
  RuntimeClient: class {
    isRemote = true
    call = callRuntime
  }
}))
vi.mock('../../../../src/main/linear/accounts/linear-token-store', () => ({
  loadCredential,
  getWorkspaceTokenProtection: async () => null
}))
vi.mock('../../../../src/main/linear/accounts/linear-workspace-registry', () => ({
  getWorkspaceState: async () => ({ workspaces: readWorkspaces() }),
  getWorkspaceFile: async () => ({ workspaces: readWorkspaces() }),
  resolveWorkspaceId: async (id?: string | null) => id ?? workspace.id,
  getCredentialError: async () => undefined
}))
vi.mock('../../../../src/main/runtime/rpc/methods/bot-write-turn', () => ({ readBotWriteTurn }))

const ASSIGNEE_ID = '8b8f0996-8ee2-4ce2-b724-9ae8134c9973'
const team = { id: 'team-id', key: 'ENG', name: 'Engineering' }
const states = [
  { id: 'open', name: 'Open', type: 'started', color: '#000000', position: 0 },
  { id: 'done', name: 'Done', type: 'completed', color: '#000000', position: 1 }
]
const issue = {
  id: 'issue-id',
  identifier: 'ENG-123',
  title: 'Fixture issue',
  url: 'https://linear.app/example/issue/ENG-123',
  team,
  state: states[0],
  updatedAt: '2026-12-02T00:00:00Z'
}

function neverCalled(): never {
  throw new Error('Unexpected worktree lookup')
}

function fixture(apiKey: string) {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(Date.UTC(2026, 11, 2))
  workspace.email = `${apiKey}@example.invalid`
  readWorkspaces.mockReturnValue([workspace])
  loadCredential.mockResolvedValue({ apiKey })
  readBotWriteTurn.mockResolvedValue(null)
  vi.stubEnv('ORCA_AGENT_SESSION_TOOL_TOKEN', undefined)
  vi.stubEnv('ORCA_TERMINAL_HANDLE', undefined)
  vi.stubEnv('ORCA_ENVIRONMENT', undefined)
  vi.stubEnv('ORCA_PAIRING_CODE', undefined)
  const stdout = vi.spyOn(console, 'log').mockImplementation(() => {})
  const stderr = vi.spyOn(console, 'error').mockImplementation(() => {})
  const runtime = new RuntimeLinearCommands({
    runtimeAvailable: () => true,
    showTerminal: neverCalled,
    resolveWorkspaceSelector: neverCalled,
    listResolvedWorktrees: async () => [],
    setWorktreeMeta: neverCalled,
    emitClientEvent: neverCalled
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the exercised handlers call only the Linear command surface, provided by the real command runtime.
  const rpcRuntime = runtime as unknown as OrcaRuntimeService
  callRuntime.mockImplementation(async (methodName: string, params: unknown) => {
    const declaration = [...LINEAR_AGENT_ACCESS_METHODS, LINEAR_MCP_ISSUE_LIST_METHOD].find(
      ({ name }) => name === methodName
    )
    if (!declaration) {
      throw new Error(`Unexpected RPC method ${methodName}`)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the selected declaration's schema parses the input before its matching handler receives it.
    const method = declaration as RpcMethod
    try {
      const result = await method.handler(method.params?.parse(params), { runtime: rpcRuntime })
      return { id: 'test', ok: true, result, _meta: { runtimeId: 'test' } }
    } catch (error) {
      if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
        throw new RuntimeClientError(
          error.code,
          error.message,
          'data' in error ? error.data : undefined
        )
      }
      throw error
    }
  })
  let currentState = states[0]
  let currentIdentifier = issue.identifier
  let currentAssignee: { id: string; displayName: string } | null = null
  let currentLabels = [{ id: 'label-existing', name: 'Existing', color: '#000000', isGroup: false }]
  let workflowStates = states
  const newLabel = { id: 'label-bug', name: 'Bug', color: '#000000', isGroup: false }
  let created = issue
  let omitMutationResult = false
  let missingCreateConfirmation:
    | 'mutation'
    | 'data'
    | 'body'
    | 'null-body'
    | 'invalid-errors'
    | undefined
  let addLabelBeforeMutation = false
  let rateLimitCommentReset: number | undefined
  let teamRows = [team]
  let stalledPageWithNewIssue = false
  const currentIssue = () => ({
    ...issue,
    identifier: currentIdentifier,
    state: currentState,
    assignee: currentAssignee,
    labelIds: currentLabels.map(({ id }) => id),
    labels: { nodes: currentLabels, pageInfo: { hasNextPage: false } }
  })
  let comment: { id: string; body: string; issue: typeof issue } | undefined
  const operations: string[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, options) => {
    expect(url).toBe('https://api.linear.app/graphql')
    const { query, variables } = JSON.parse(String(options?.body))
    const operation = /^\s*(?:query|mutation)\s+(\w+)/.exec(query)?.[1] ?? query
    operations.push(operation)
    const pageInfo = { hasNextPage: false }
    switch (operation) {
      case 'OrcaAgentLinearIssue':
      case 'OrcaLinearIssueWriteTarget':
        return Response.json({ data: { issue: currentIssue() } })
      case 'OrcaLinearIssueByUuid':
      case 'issue':
        return Response.json({
          data: {
            issue: variables?.id === created.id && created !== issue ? created : currentIssue()
          }
        })
      case 'OrcaAgentLinearSearch':
        return Response.json({
          data: {
            searchIssues: {
              nodes: [currentIssue()],
              totalCount: 2,
              pageInfo: { hasNextPage: true }
            }
          }
        })
      case 'OrcaLinearListIssues': {
        const nodes = [currentIssue()]
        if (stalledPageWithNewIssue && variables.after) {
          nodes.push({ ...currentIssue(), id: 'next-issue', identifier: 'ENG-125' })
        }
        return Response.json({
          data: {
            issues: { nodes, pageInfo: { hasNextPage: true, endCursor: 'next' } }
          }
        })
      }
      case 'teams':
      case 'OrcaLinearTeams': {
        const start = Number(variables.after ?? 0)
        const end = start + variables.first
        return Response.json({
          data: {
            teams: {
              pageInfo: { hasNextPage: end < teamRows.length, endCursor: String(end) },
              nodes: teamRows.slice(start, end)
            }
          }
        })
      }
      case 'OrcaLinearTeamStates':
        return Response.json({
          data: { team: { ...team, states: { nodes: workflowStates, pageInfo } } }
        })
      case 'team':
        return Response.json({ data: { team } })
      case 'team_labels':
      case 'OrcaLinearTeamLabels':
        return Response.json({
          data: { team: { ...team, labels: { nodes: [...currentLabels, newLabel], pageInfo } } }
        })
      case 'viewer':
      case 'OrcaLinearViewer':
        return Response.json({ data: { viewer: { id: 'self', displayName: 'Me' } } })
      case 'updateIssue':
      case 'OrcaLinearUpdateIssue':
        currentState =
          workflowStates.find((state) => state.id === variables.input.stateId) ?? currentState
        if ('assigneeId' in variables.input) {
          currentAssignee = variables.input.assigneeId
            ? { id: variables.input.assigneeId, displayName: 'Fixture assignee' }
            : null
        }
        if (addLabelBeforeMutation) {
          currentLabels.push({
            id: 'label-concurrent',
            name: 'Added concurrently',
            color: '#000000',
            isGroup: false
          })
          addLabelBeforeMutation = false
        }
        if (
          variables.input.addedLabelIds?.includes(newLabel.id) &&
          !currentLabels.some(({ id }) => id === newLabel.id)
        ) {
          currentLabels.push(newLabel)
        }
        if (variables.input.removedLabelIds) {
          currentLabels = currentLabels.filter(
            ({ id }) => !variables.input.removedLabelIds.includes(id)
          )
        }
        if ('labelIds' in variables.input) {
          currentLabels = [...currentLabels, newLabel].filter(({ id }) =>
            variables.input.labelIds.includes(id)
          )
        }
        return Response.json({
          data: {
            issueUpdate: { success: true, issue: omitMutationResult ? null : currentIssue() }
          },
          ...(omitMutationResult
            ? { errors: [{ message: 'Issue details unavailable', path: ['issueUpdate', 'issue'] }] }
            : {})
        })
      case 'createIssue':
      case 'OrcaLinearCreateIssue':
        created = {
          ...issue,
          id: variables.input.id,
          identifier: 'ENG-124',
          title: variables.input.title
        }
        if (missingCreateConfirmation === 'body') {
          return new Response('{', { headers: { 'content-type': 'application/json' } })
        }
        if (missingCreateConfirmation === 'data') {
          return Response.json({ data: null })
        }
        if (missingCreateConfirmation === 'null-body') {
          return Response.json(null)
        }
        if (missingCreateConfirmation === 'invalid-errors') {
          return Response.json({ errors: {} })
        }
        return Response.json({
          data: missingCreateConfirmation ? {} : { issueCreate: { success: true, issue: created } }
        })
      case 'createComment':
      case 'OrcaLinearCreateComment':
        comment = { ...variables.input, issue: currentIssue() }
        if (rateLimitCommentReset !== undefined) {
          return Response.json(
            {
              data: null,
              errors: [
                {
                  message: 'Rate limit exceeded',
                  path: ['commentCreate', 'comment'],
                  extensions: { code: 'RATELIMITED' }
                }
              ]
            },
            {
              headers: { 'x-ratelimit-complexity-reset': String(rateLimitCommentReset) }
            }
          )
        }
        return Response.json({ data: { commentCreate: { success: true, comment } } })
      case 'OrcaLinearCommentByUuid':
        return Response.json({ data: { comment } })
      default:
        throw new Error(`Unexpected GraphQL operation ${operation}`)
    }
  })
  vi.stubGlobal('fetch', fetch)
  const invoke = async (...args: string[]) => {
    operations.length = 0
    stdout.mockClear()
    stderr.mockClear()
    const previousExitCode = process.exitCode ?? 0
    process.exitCode = 0
    try {
      await main(['linear', ...args], '/tmp')
      return {
        operations: [...operations],
        stdout: stdout.mock.calls.map(([value]) => String(value)).join(''),
        stderr: stderr.mock.calls.map(([value]) => String(value)).join(''),
        exitCode: process.exitCode
      }
    } finally {
      process.exitCode = previousExitCode
    }
  }
  const run = async (...args: string[]) => {
    const result = await invoke(...args)
    expect(result.exitCode, result.stdout + result.stderr).toBe(0)
    expect(result.stdout).not.toBe('')
    return result.operations
  }
  return {
    fetch,
    run,
    invoke,
    runtime,
    omitIssueFromUpdate: () => {
      omitMutationResult = true
    },
    omitCreateConfirmation: (mode: NonNullable<typeof missingCreateConfirmation>) => {
      missingCreateConfirmation = mode
    },
    addLabelBeforeMutation: () => {
      addLabelBeforeMutation = true
    },
    rateLimitCommentResult: (reset: number) => {
      rateLimitCommentReset = reset
    },
    seedTeams: (size: number) => {
      teamRows = Array.from({ length: size }, (_, index) => ({
        id: `team-${index}`,
        key: `T${index}`,
        name: `Team ${index}`
      }))
    },
    stallWithNewIssue: () => {
      stalledPageWithNewIssue = true
    },
    moveIssue: (identifier: string) => {
      currentIdentifier = identifier
    },
    changeDoneState: () => {
      workflowStates = [states[0], { ...states[1], id: 'new-done' }]
    },
    replaceLabels: () => {
      currentLabels = [
        { id: 'label-external', name: 'Added remotely', color: '#000000', isGroup: false }
      ]
    },
    changeAssignee: (id: string) => {
      currentAssignee = { id, displayName: 'Changed remotely' }
    },
    reopenIssue: () => {
      currentState = states[0]
    }
  }
}

it('uses the current issue identity to guard and perform bot comments', async () => {
  const { invoke, moveIssue, run } = fixture('waking-issue-test')
  vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 2))
  await run('issue', 'ENG-123', '--json')
  readBotWriteTurn.mockResolvedValue({
    bot: { name: 'Fixture bot' },
    inConversation: true,
    turn: {
      rootItemId: null,
      request: null,
      askers: [],
      askedBy: [],
      actingOnRequestId: null,
      requestIds: [],
      typedByOwner: true,
      wokenAt: { source: 'linear', placeId: 'ENG-456' }
    }
  })
  moveIssue('ENG-456')
  const blocked = await invoke('comment', 'add', 'ENG-123', '--body', 'Fixture comment', '--json')
  expect(JSON.parse(blocked.stdout).error.code).toBe('linear_waking_issue')
  expect(blocked.operations).toEqual(['OrcaLinearIssueWriteTarget'])

  moveIssue('ENG-789')
  expect(await run('comment', 'add', 'ENG-123', '--body', 'Fixture comment', '--json')).toEqual([
    'OrcaLinearIssueWriteTarget',
    'OrcaLinearCreateComment'
  ])
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

// Guards the CLI request amplification fixed in #54969.
it('uses only the reads and mutation payloads each CLI command needs', async () => {
  const { fetch, run, invoke } = fixture('request-count-test')
  expect(await run('issue', 'ENG-123', '--json')).toEqual(['OrcaAgentLinearIssue'])
  const search = await invoke('search', 'fixture', '--limit', '1', '--json')
  expect(search.operations).toEqual(['OrcaAgentLinearSearch'])
  expect(JSON.parse(search.stdout).result.truncated).toBe(true)
  const searchRequest = JSON.parse(String(fetch.mock.lastCall?.[1]?.body))
  expect(searchRequest.variables.first).toBe(1)
  expect(searchRequest.query).not.toMatch(/description|labels\(|branchName|cycle\s*\{/)

  const list = await invoke('list-issues', '--limit', '1', '--json')
  expect(list.operations).toEqual(['OrcaLinearListIssues'])
  expect(JSON.parse(list.stdout).result.meta.nextCursor).toBeTruthy()
  expect(JSON.parse(String(fetch.mock.lastCall?.[1]?.body)).variables.first).toBe(1)

  expect(await run('status', 'set', 'ENG-123', '--to', 'Done', '--json')).toEqual([
    'OrcaLinearIssueWriteTarget',
    'OrcaLinearTeamStates',
    'OrcaLinearUpdateIssue'
  ])
  expect(await run('assignee', 'set', 'ENG-123', '--to-id', ASSIGNEE_ID, '--json')).toEqual([
    'OrcaLinearIssueByUuid',
    'OrcaLinearUpdateIssue'
  ])
  expect(await run('assignee', 'set', 'ENG-123', '--me', '--json')).toEqual([
    'OrcaLinearIssueByUuid',
    'viewer',
    'OrcaLinearUpdateIssue'
  ])
  expect(await run('label', 'add', 'ENG-123', '--label', 'Bug', '--json')).toEqual([
    'OrcaLinearIssueByUuid',
    'OrcaLinearTeamLabels',
    'OrcaLinearUpdateIssue'
  ])
  expect(await run('create', '--team', 'ENG', '--title', 'Fixture create', '--json')).toEqual([
    'OrcaLinearTeams',
    'OrcaLinearCreateIssue'
  ])
  expect(await run('team', 'states', '--team', 'ENG', '--json')).toEqual([
    'OrcaLinearTeams',
    'OrcaLinearTeamStates'
  ])
  expect(await run('comment', 'add', 'ENG-123', '--body', 'Fixture comment', '--json')).toEqual([
    'OrcaLinearIssueWriteTarget',
    'OrcaLinearCreateComment'
  ])
  expect(await run('--help')).toEqual([])
})

it('stops on a stalled cursor while keeping new issues and dropping duplicates', async () => {
  const { invoke, stallWithNewIssue } = fixture('stalled-issue-list-test')
  stallWithNewIssue()
  const result = await invoke('list-issues', '--limit', '3', '--json')
  expect(result.exitCode).toBe(0)
  expect(result.operations).toEqual(['OrcaLinearListIssues', 'OrcaLinearListIssues'])
  expect(JSON.parse(result.stdout).result).toMatchObject({
    truncated: true,
    meta: { returned: 2 },
    issues: [{ id: 'issue-id' }, { id: 'next-issue' }]
  })
  expect(JSON.parse(result.stdout).result.meta.nextCursor).toBeUndefined()
})

it('reads immediately after writes and reflects subsequent external issue edits', async () => {
  const { run, invoke, reopenIssue } = fixture('issue-freshness-test')
  vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 2))
  await run('issue', 'ENG-123', '--json')
  await run('search', 'fixture', '--limit', '1', '--json')
  await run('list-issues', '--limit', '1', '--json')
  await run('status', 'set', 'ENG-123', '--to', 'Done', '--json')
  const read = async () => {
    const result = await invoke('issue', 'ENG-123', '--json')
    expect(result.operations).toEqual(['OrcaAgentLinearIssue'])
    return JSON.parse(result.stdout).result.issue.state.id
  }
  expect(await read()).toBe('done')
  for (const args of [
    ['search', 'fixture', '--limit', '1'],
    ['list-issues', '--limit', '1']
  ]) {
    const result = await invoke(...args, '--json')
    expect(result.operations).toHaveLength(1)
    expect(JSON.parse(result.stdout).result.issues[0].state.id).toBe('done')
  }
  reopenIssue()
  expect(await read()).toBe('open')
})

it('resolves workflow states and mutable issue fields fresh before writing', async () => {
  const { invoke, run, changeDoneState, changeAssignee, replaceLabels } =
    fixture('write-freshness-test')
  vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 2))
  await run('team', 'states', '--team', 'ENG', '--json')
  await run('issue', 'ENG-123', '--json')
  changeDoneState()
  const status = await invoke('status', 'set', 'ENG-123', '--to', 'Done', '--json')
  expect(JSON.parse(status.stdout).result.state.id).toBe('new-done')
  changeAssignee('remote-owner')
  const assigned = await invoke('assignee', 'set', 'ENG-123', '--to-id', ASSIGNEE_ID, '--json')
  expect(JSON.parse(assigned.stdout).result.previous.assignee.id).toBe('remote-owner')
  await run('issue', 'ENG-123', '--json')
  replaceLabels()
  const labeled = await invoke('label', 'add', 'ENG-123', '--label', 'Bug', '--json')
  expect(JSON.parse(labeled.stdout).result.current.labels.map(({ id }) => id)).toEqual([
    'label-external',
    'label-bug'
  ])
})

it('reads back a successful mutation with a partial payload without writing again', async () => {
  const { invoke, omitIssueFromUpdate } = fixture('partial-mutation-test')
  omitIssueFromUpdate()
  const result = await invoke('assignee', 'set', 'ENG-123', '--to-id', ASSIGNEE_ID, '--json')
  expect(result.operations).toEqual([
    'OrcaLinearIssueByUuid',
    'OrcaLinearUpdateIssue',
    'OrcaLinearIssueByUuid'
  ])
  expect(JSON.parse(result.stdout).result.current.assignee.id).toBe(ASSIGNEE_ID)
})

it('preserves unrelated labels added between a fresh read and an additive write', async () => {
  const { addLabelBeforeMutation, invoke } = fixture('label-concurrency-test')
  addLabelBeforeMutation()
  const result = await invoke('label', 'add', 'ENG-123', '--label', 'Bug', '--json')
  expect(result.exitCode).toBe(0)
  expect(JSON.parse(result.stdout).result.current.labels.map(({ id }) => id)).toEqual([
    'label-existing',
    'label-concurrent',
    'label-bug'
  ])
  expect(result.operations).toEqual([
    'OrcaLinearIssueByUuid',
    'OrcaLinearTeamLabels',
    'OrcaLinearUpdateIssue'
  ])
})

it.each(['mutation', 'data', 'body', 'null-body', 'invalid-errors'] as const)(
  'reports unconfirmed when write response is missing its %s',
  async (mode) => {
    const { invoke, omitCreateConfirmation } = fixture(`missing-create-confirmation-${mode}`)
    omitCreateConfirmation(mode)
    const result = await invoke('create', '--team', 'ENG', '--title', 'Committed issue', '--json')
    expect(result.exitCode).toBe(1)
    const { error } = JSON.parse(result.stdout)
    expect(error.code).toBe('linear_write_unconfirmed')
    expect(error.data.nextSteps[0]).toContain(`--write-id=${error.data.writeId}`)
    expect(result.operations).toEqual(['OrcaLinearTeams', 'OrcaLinearCreateIssue'])
  }
)

it('keeps the write ID when a committed comment response is rate-limited', async () => {
  const { fetch, invoke, rateLimitCommentResult } = fixture('comment-result-rate-limit')
  const now = Date.UTC(2026, 11, 2, 11, 13)
  vi.spyOn(Date, 'now').mockReturnValue(now)
  rateLimitCommentResult(now + 120_000)
  const result = await invoke('comment', 'add', 'ENG-123', '--body', 'Fixture comment', '--json')
  const { error } = JSON.parse(result.stdout)
  expect(error.code).toBe('linear_write_unconfirmed')
  expect(error.message).toContain('Linear rate limit, retry after 11:15 UTC')
  const writeId = JSON.parse(String(fetch.mock.calls[1][1]?.body)).variables.input.id
  expect(error.data.writeId).toBe(writeId)
  expect(error.data.nextSteps[0]).toContain(`--write-id=${writeId}`)
  expect(result.operations).toEqual(['OrcaLinearIssueWriteTarget', 'OrcaLinearCreateComment'])
  const blocked = await invoke('issue', 'ENG-123', '--json')
  expect(JSON.parse(blocked.stdout).error.code).toBe('linear_rate_limited')
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('keeps the provider team page size and reads only the pages required', async () => {
  const { invoke, seedTeams } = fixture('team-count-test')
  seedTeams(75)
  const result = await invoke('team', 'list', '--json')
  expect(result.exitCode).toBe(0)
  expect(JSON.parse(result.stdout).result.teams).toHaveLength(75)
  expect(result.operations).toEqual(['OrcaLinearTeams'])

  seedTeams(101)
  const twoPages = await invoke('team', 'list', '--json')
  expect(twoPages.exitCode).toBe(0)
  expect(JSON.parse(twoPages.stdout).result.teams).toHaveLength(101)
  expect(twoPages.operations).toEqual(['OrcaLinearTeams', 'OrcaLinearTeams'])
})

it('bounds a cooldown when the provider sends an implausibly distant reset', async () => {
  const { fetch, invoke, run } = fixture('bounded-limit-test')
  const now = Date.UTC(2026, 11, 2, 11, 13)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  fetch.mockResolvedValueOnce(
    new Response('Slow down', {
      status: 429,
      headers: {
        'retry-after': '315360000',
        'x-ratelimit-requests-reset': String(now + 315360000000)
      }
    })
  )
  const blocked = await invoke('issue', 'ENG-123', '--json')
  expect(JSON.parse(blocked.stdout).error.message).toBe('Linear rate limit, retry after 13:13 UTC')
  clock.mockReturnValue(now + 7_200_000 - 1)
  await invoke('issue', 'ENG-123', '--json')
  expect(fetch).toHaveBeenCalledTimes(1)
  clock.mockReturnValue(now + 7_200_000)
  expect(await run('issue', 'ENG-123', '--json')).toEqual(['OrcaAgentLinearIssue'])
})

it('shares a GraphQL rate-limit reset with CLI reads, writes and app issue reads', async () => {
  const { fetch, invoke, run, runtime } = fixture('graphql-limit-test')
  const now = Date.UTC(2026, 11, 2, 11, 13)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  const reset = now + 120_000
  await run('issue', 'ENG-123', '--json')
  fetch.mockResolvedValueOnce(
    Response.json(
      { errors: [{ message: 'Request blocked', extensions: { code: 'RATELIMITED' } }] },
      {
        headers: {
          'x-ratelimit-requests-remaining': '0',
          'x-ratelimit-requests-reset': String(reset)
        }
      }
    )
  )
  const write = await invoke('comment', 'add', 'ENG-123', '--body', 'Fixture comment', '--json')
  expect(write.exitCode).toBe(1)
  expect(JSON.parse(write.stdout).error).toMatchObject({
    code: 'linear_rate_limited',
    message: 'Linear rate limit, retry after 11:15 UTC'
  })
  expect(fetch).toHaveBeenCalledTimes(2)

  const read = await invoke('team', 'states', '--team', 'ENG', '--json')
  expect(JSON.parse(read.stdout).error.code).toBe('linear_rate_limited')
  await expect(runtime.linearGetIssue('ENG-123')).rejects.toThrow(
    'Linear rate limit, retry after 11:15 UTC'
  )
  clock.mockReturnValue(reset - 1)
  const blocked = await invoke('issue', 'ENG-123', '--json')
  expect(JSON.parse(blocked.stdout).error.code).toBe('linear_rate_limited')
  expect(fetch).toHaveBeenCalledTimes(2)

  clock.mockReturnValue(reset)
  expect(await run('issue', 'ENG-123', '--json')).toEqual(['OrcaAgentLinearIssue'])
})

it('honors an HTTP 429 Retry-After date without retrying', async () => {
  const { fetch, invoke, run } = fixture('http-limit-test')
  const now = Date.UTC(2026, 11, 2, 11, 13)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  const reset = now + 30_000
  fetch.mockResolvedValueOnce(
    new Response('Slow down', {
      status: 429,
      headers: { 'retry-after': new Date(reset).toUTCString() }
    })
  )
  const blocked = await invoke('issue', 'ENG-123', '--json')
  expect(JSON.parse(blocked.stdout).error).toMatchObject({
    code: 'linear_rate_limited',
    message: 'Linear rate limit, retry after 11:14 UTC'
  })
  clock.mockReturnValue(reset - 1)
  await invoke('issue', 'ENG-123', '--json')
  expect(fetch).toHaveBeenCalledTimes(1)

  clock.mockReturnValue(reset)
  expect(await run('issue', 'ENG-123', '--json')).toEqual(['OrcaAgentLinearIssue'])
})

it('uses Retry-After when it is earlier than the provider bucket reset', async () => {
  const { fetch, invoke, run } = fixture('retry-after-priority-test')
  const now = Date.UTC(2026, 11, 2, 11, 13)
  vi.setSystemTime(now)
  fetch.mockResolvedValueOnce(
    new Response('Slow down', {
      status: 429,
      headers: {
        'retry-after': '2',
        'x-ratelimit-requests-remaining': '0',
        'x-ratelimit-requests-reset': String(now + 3_600_000)
      }
    })
  )
  await invoke('issue', 'ENG-123', '--json')
  vi.setSystemTime(now + 1_999)
  await invoke('issue', 'ENG-123', '--json')
  expect(fetch).toHaveBeenCalledTimes(1)
  vi.setSystemTime(now + 2_000)
  expect(await run('issue', 'ENG-123', '--json')).toEqual(['OrcaAgentLinearIssue'])
})

it('shares the cooldown with new clients after a login token refresh', async () => {
  const { fetch } = fixture('login-limit-test')
  vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 2, 11, 13))
  fetch.mockResolvedValueOnce(new Response('Authentication required', { status: 401 }))
  fetch.mockResolvedValueOnce(
    new Response('Slow down', { status: 429, headers: { 'retry-after': '60' } })
  )

  const reauthorize = async () => 'Bearer refreshed-oauth-token'
  const oldClient = createLinearClient({ accessToken: 'stale-oauth-token', reauthorize })
  await expect(oldClient.viewer).rejects.toThrow('Linear rate limit, retry after 11:14 UTC')
  expect(
    fetch.mock.calls.map(([, request]) => new Headers(request?.headers).get('Authorization'))
  ).toEqual(['Bearer stale-oauth-token', 'Bearer refreshed-oauth-token'])

  const refreshedClient = createLinearClient({ accessToken: 'refreshed-oauth-token' })
  await expect(refreshedClient.viewer).rejects.toThrow('Linear rate limit, retry after 11:14 UTC')
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('shares a connected account cooldown across keys while keeping their successful reads separate', async () => {
  const { fetch, invoke, run, runtime } = fixture('first-key')
  vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 2, 11, 13))
  expect(await run('issue', 'ENG-123', '--json')).toEqual(['OrcaAgentLinearIssue'])
  loadCredential.mockResolvedValue({ apiKey: 'second-key' })
  expect(await run('issue', 'ENG-123', '--json')).toEqual(['OrcaAgentLinearIssue'])
  fetch.mockResolvedValueOnce(
    new Response('Slow down', { status: 429, headers: { 'retry-after': '60' } })
  )
  await invoke('team', 'states', '--team', 'ENG', '--json')
  await expect(runtime.linearConnect('second-key')).resolves.toMatchObject({
    ok: false,
    error: 'Linear rate limit, retry after 11:14 UTC'
  })

  loadCredential.mockResolvedValue({ apiKey: 'first-key' })
  const blocked = await invoke('issue', 'ENG-123', '--json')
  expect(JSON.parse(blocked.stdout).error.code).toBe('linear_rate_limited')
  expect(fetch).toHaveBeenCalledTimes(3)
})

it('lists healthy workspaces while a different workspace is cooling down', async () => {
  const { fetch, invoke, runtime } = fixture('limited-workspace')
  readWorkspaces.mockReturnValue([workspace, { ...workspace, id: 'healthy-workspace' }])
  loadCredential.mockImplementation(async (id: string) => ({ apiKey: id }))
  fetch.mockResolvedValueOnce(
    new Response('Slow down', { status: 429, headers: { 'retry-after': '60' } })
  )

  const limited = await invoke(
    'team',
    'states',
    '--team',
    'ENG',
    '--workspace',
    workspace.id,
    '--json'
  )
  expect(JSON.parse(limited.stdout).error.code).toBe('linear_rate_limited')
  await expect(runtime.linearListTeams('all')).resolves.toMatchObject([
    { workspaceId: 'healthy-workspace', key: 'ENG' }
  ])
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('does not write an unscoped issue when a throttled workspace could also match', async () => {
  const { fetch, invoke, run } = fixture('unscoped-write-test')
  const alternate = { ...workspace, id: 'alternate-workspace' }
  readWorkspaces.mockReturnValue([workspace, alternate])
  loadCredential.mockImplementation(async (id: string) => ({ apiKey: `unscoped-write-${id}` }))
  fetch.mockResolvedValueOnce(
    new Response('Slow down', { status: 429, headers: { 'retry-after': '60' } })
  )
  const limited = await invoke('issue', 'ENG-123', '--workspace', workspace.id, '--json')
  expect(JSON.parse(limited.stdout).error.code).toBe('linear_rate_limited')

  const blocked = await invoke('status', 'set', 'ENG-123', '--to', 'Done', '--json')
  expect(JSON.parse(blocked.stdout).error.code).toBe('linear_rate_limited')
  expect(blocked.operations).toEqual(['OrcaLinearIssueWriteTarget'])

  expect(
    await run('status', 'set', 'ENG-123', '--to', 'Done', '--workspace', alternate.id, '--json')
  ).toEqual(['OrcaLinearIssueWriteTarget', 'OrcaLinearTeamStates', 'OrcaLinearUpdateIssue'])
  vi.setSystemTime(Date.UTC(2026, 11, 2) + 60_000)
  const ambiguous = await invoke('status', 'set', 'ENG-123', '--to', 'Done', '--json')
  expect(JSON.parse(ambiguous.stdout).error.code).toBe('linear_workspace_ambiguous')
  expect(ambiguous.operations).toEqual(['OrcaLinearIssueWriteTarget', 'OrcaLinearIssueWriteTarget'])
})
