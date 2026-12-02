import { afterEach, expect, it, vi } from 'vitest'
import { main } from '../../../../src/cli/index'
import { RuntimeClientError } from '../../../../src/cli/runtime/connection/types'
import { RuntimeLinearCommands } from '../../../../src/main/runtime/integrations/linear/runtime-linear-connection-commands'
import { LINEAR_AGENT_ACCESS_METHODS } from '../../../../src/main/runtime/rpc/methods/integrations/linear/linear-agent-access'
import { setActiveSink } from '../../../../src/main/observability/tracer'
import type { OrcaRuntimeService } from '../../../../src/main/runtime/orca-runtime'
import type { RpcMethod } from '../../../../src/main/runtime/rpc/core'
import { withLinearRpcCaller } from '../../../../src/main/linear/requests/linear-request-caller'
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the four exercised handlers call only the Linear command surface, provided by the real command runtime.
  const rpcRuntime = runtime as unknown as OrcaRuntimeService
  callRuntime.mockImplementation(async (methodName: string, params: unknown) => {
    const declaration = LINEAR_AGENT_ACCESS_METHODS.find(({ name }) => name === methodName)
    if (!declaration) {
      throw new Error(`Unexpected RPC method ${methodName}`)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the selected declaration's schema parses the input before its matching handler receives it.
    const method = declaration as RpcMethod
    try {
      const result = await withLinearRpcCaller(methodName, true, () =>
        method.handler(method.params?.parse(params), {
          runtime: rpcRuntime
        })
      )
      return { id: 'test', ok: true, result, _meta: { runtimeId: 'test' } }
    } catch (error) {
      if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
        throw new RuntimeClientError(error.code, error.message)
      }
      throw error
    }
  })
  let currentState = states[0]
  let currentIdentifier = issue.identifier
  let comment: { id: string; body: string; issue: typeof issue } | undefined
  const operations: string[] = []
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, options) => {
    expect(url).toBe('https://api.linear.app/graphql')
    const { query, variables } = JSON.parse(String(options?.body))
    const operation = /^\s*(?:query|mutation)\s+(\w+)/.exec(query)?.[1] ?? query
    operations.push(operation)
    const page = { nodes: states, pageInfo: { hasNextPage: false } }
    switch (operation) {
      case 'OrcaAgentLinearIssue':
      case 'OrcaLinearIssueByUuid':
        return Response.json({
          data: { issue: { ...issue, identifier: currentIdentifier, state: currentState } }
        })
      case 'teams':
        return Response.json({ data: { teams: { ...page, nodes: [team] } } })
      case 'OrcaLinearTeamStates':
        return Response.json({ data: { team: { ...team, states: page } } })
      case 'updateIssue':
        currentState = states.find((state) => state.id === variables.input.stateId) ?? currentState
        return Response.json({ data: { issueUpdate: { success: true } } })
      case 'createComment':
        comment = { ...variables.input, issue: { ...issue, identifier: currentIdentifier } }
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
    moveIssue: (identifier: string) => {
      currentIdentifier = identifier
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
  expect(blocked.operations).toEqual(['OrcaAgentLinearIssue'])

  moveIssue('ENG-789')
  expect(await run('comment', 'add', 'ENG-123', '--body', 'Fixture comment', '--json')).toEqual([
    'OrcaAgentLinearIssue',
    'createComment',
    'OrcaLinearCommentByUuid'
  ])
})

afterEach(() => {
  setActiveSink(null)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

// Guards the CLI request amplification fixed in #54969.
it('counts GraphQL requests through the CLI against a mocked Linear endpoint', async () => {
  const { run, invoke, reopenIssue } = fixture('request-count-test')
  vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 2))
  const spans: unknown[] = []
  setActiveSink({ push: (record) => spans.push(record), flush() {}, close() {} })

  expect(await run('issue', 'ENG-123', '--json')).toEqual(['OrcaAgentLinearIssue'])
  expect(await run('issue', 'ENG-123', '--json')).toEqual([])

  loadCredential.mockResolvedValue({ apiKey: 'count-cold-status' })
  expect(await run('status', 'set', 'ENG-123', '--to', 'Done', '--json')).toEqual([
    'OrcaAgentLinearIssue',
    'OrcaLinearTeamStates',
    'updateIssue',
    'OrcaLinearIssueByUuid'
  ])
  const readback = await invoke('issue', 'ENG-123', '--json')
  expect(readback.operations).toEqual(['OrcaAgentLinearIssue'])
  expect(JSON.parse(readback.stdout).result.issue.state.id).toBe('done')
  reopenIssue()
  expect(await run('status', 'set', 'ENG-123', '--to', 'Done', '--json')).toEqual([
    'OrcaAgentLinearIssue',
    'updateIssue',
    'OrcaLinearIssueByUuid'
  ])
  expect(await run('status', 'set', 'ENG-123', '--to', 'Done', '--json')).toEqual([
    'OrcaAgentLinearIssue'
  ])

  loadCredential.mockResolvedValue({ apiKey: 'count-cold-team' })
  expect(await run('team', 'states', '--team', 'ENG', '--json')).toEqual([
    'teams',
    'OrcaLinearTeamStates'
  ])
  expect(await run('team', 'states', '--team', 'ENG', '--json')).toEqual([])

  expect(await run('comment', 'add', 'ENG-123', '--body', 'Fixture comment', '--json')).toEqual([
    'OrcaAgentLinearIssue',
    'createComment',
    'OrcaLinearCommentByUuid'
  ])
  expect(await run('comment', 'add', 'ENG-123', '--body', 'Another comment', '--json')).toEqual([
    'createComment',
    'OrcaLinearCommentByUuid'
  ])
  expect(await run('--help')).toEqual([])
  for (const caller of [
    'linear issue',
    'linear status set',
    'linear team states',
    'linear comment add'
  ]) {
    expect(spans).toContainEqual(
      expect.objectContaining({
        name: 'linear.request',
        attributes: expect.objectContaining({ 'linear.caller': caller })
      })
    )
  }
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

it('keeps both cached and in-flight viewer reads scoped to the credential that authorized them', async () => {
  const { fetch } = fixture('login-isolation-test')
  const unauthorized = () => new Response('Authentication required', { status: 401 })
  const pending = Promise.withResolvers<Response>()
  fetch.mockReturnValueOnce(pending.promise)
  fetch.mockResolvedValueOnce(Response.json({ data: { viewer: { id: 'refreshed-viewer' } } }))
  fetch.mockResolvedValueOnce(unauthorized())

  const accessToken = 'initial-token'
  const authorized = createLinearClient({
    accessToken,
    reauthorize: async () => 'Bearer new-token'
  }).viewer
  const unauthorizedClient = createLinearClient({ accessToken, reauthorize: async () => null })
  const sibling = expect(unauthorizedClient.viewer).rejects.toThrow('Authentication required')
  pending.resolve(unauthorized())

  await expect(authorized).resolves.toMatchObject({ id: 'refreshed-viewer' })
  await sibling
  await expect(unauthorizedClient.viewer).rejects.toThrow('Authentication required')
  expect(fetch).toHaveBeenCalledTimes(3)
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

it.each([35, 350])(
  'coalesces %i concurrent viewer reads and lets one reader cancel',
  async (readers) => {
    const { fetch } = fixture(`burst-${readers}`)
    const scope = { apiKey: `burst-${readers}` }
    const now = Date.UTC(2026, 11, 2)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    const aborted = new AbortController()
    const first = Promise.withResolvers<Response>()
    fetch.mockReturnValueOnce(first.promise)
    const client = createLinearClient({ ...scope, signal: aborted.signal })
    const canceled = client.viewer
    const siblings = Array.from({ length: readers - 1 }, () => createLinearClient(scope).viewer)
    aborted.abort(new Error('Fixture reader canceled'))
    await expect(canceled).rejects.toThrow('Fixture reader canceled')
    first.resolve(Response.json({ data: { viewer: { id: 'viewer-id' } } }))
    await expect(Promise.all(siblings)).resolves.toHaveLength(readers - 1)
    expect(fetch).toHaveBeenCalledTimes(1)

    await expect(createLinearClient(scope).viewer).resolves.toMatchObject({ id: 'viewer-id' })
    expect(fetch).toHaveBeenCalledTimes(1)

    clock.mockReturnValue(now + 30_000)
    fetch.mockResolvedValueOnce(Response.json({ data: { viewer: { id: 'updated-viewer' } } }))
    await expect(createLinearClient(scope).viewer).resolves.toMatchObject({ id: 'updated-viewer' })
    expect(fetch).toHaveBeenCalledTimes(2)
  }
)
