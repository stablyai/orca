import { describe, expect, it, vi } from 'vitest'
import { CodexAppServerRequestError } from '../../app-server/codex-app-server-request-error'
import { openCodexThread } from '../threads/codex-structured-thread-open'
import { openCodexStructuredSession } from './codex-structured-session-start'
import { readLiveCodexSessionOptions } from '../catalog/codex-structured-session-options'
import { codexStructuredPermissionPolicy } from '#shared/agent-launch/permissions/codex-permission-policy'

type Context = Parameters<typeof openCodexStructuredSession>[0]
type Call = {
  method: string
  params: Record<string, unknown> | undefined
  options?: { timeoutMs?: number | null }
}

const NOTION_URL = 'mcp_servers.notion.url'

const refusal = (method: string, name = 'notion') => {
  const text = `failed to load configuration: url is not supported for stdio\nin \`mcp_servers.${name}\``
  return new CodexAppServerRequestError(
    method,
    -32600,
    `codex app-server ${method} failed: ${text}`,
    text
  )
}

/**
 * `refuseUntilFitted` models a command server that conflicts with the thread's remote notion.
 */
function codexAppServer(
  loaded: Record<string, unknown> | null,
  refuseUntilFitted = false,
  answer?: (method: string, params: Record<string, unknown> | undefined) => unknown
) {
  const calls: Call[] = []
  const request = vi.fn(
    async (method: string, params?: Record<string, unknown>, options?: Call['options']) => {
      calls.push({ method, params, options })
      const own = await answer?.(method, params)
      if (own !== undefined) {
        return own
      }
      if (method === 'config/read') {
        if (!loaded) {
          throw new Error('config/read failed')
        }
        return { config: { mcp_servers: loaded } }
      }
      if (method === 'thread/start' || method === 'thread/resume') {
        const config = params?.config
        if (
          refuseUntilFitted &&
          typeof config === 'object' &&
          config !== null &&
          NOTION_URL in config
        ) {
          throw refusal(method)
        }
        const id = method === 'thread/resume' ? String(params?.threadId) : 'thread-new'
        return { thread: { id, turns: [] }, model: 'gpt', serviceTier: null }
      }
      return {}
    }
  )
  const connection = {
    closed: false,
    request,
    notify: vi.fn(),
    respond: vi.fn(),
    respondWithError: vi.fn(),
    close: vi.fn(async () => true)
  }
  return { connection, calls }
}

function context(
  connection: ReturnType<typeof codexAppServer>['connection'],
  resumeThreadId: string | null,
  extra: Record<string, unknown> = {}
) {
  const warn = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields an open reads
  const start = {
    input: { identity: { sessionId: 's1' }, fence: 1 },
    deps: { logger: { warn, error: vi.fn(), info: vi.fn() } },
    launch: {
      cwd: '/work',
      codexHome: '',
      resumeThreadId,
      visuals: { folder: '/scratch', skill: { skillsRoot: '/skills' } },
      threadConfig: { [NOTION_URL]: 'https://mcp.notion.com/mcp', web_search: 'live' },
      ...extra
    },
    account: undefined,
    sessions: new Map(),
    acquisitions: { assertCurrent: vi.fn(), deleteIfCurrent: vi.fn() },
    attempt: {
      acquisitionGeneration: 'g7',
      exitError: null,
      window: { appliedSettings: { observe: vi.fn() }, prompts: {}, drain: () => [] }
    },
    connection,
    translator: null,
    dispatchEchoes: {},
    subagentExecutions: {},
    setPrimaryThreadId: vi.fn(),
    forceCloseUnexpected: vi.fn()
  } as unknown as Context
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields an open reads
  const openInput = {
    sessionId: 's1',
    fence: 1,
    acquisitionGeneration: 'g7',
    signal: new AbortController().signal
  } as Parameters<typeof openCodexStructuredSession>[1]
  return { start, openInput, warn }
}

describe('a native chat Codex start with a bot’s tools', () => {
  it('never replaces an archived thread when it resumes again without a refused server', async () => {
    let resumes = 0
    const server = codexAppServer({}, false, (method) => {
      if (method === 'thread/resume') {
        resumes += 1
        // Archived; then, unarchived, the open refuses notion; then, opened again, no rollout.
        const text = [
          'thread thread-old is archived',
          'failed to load configuration: url is not supported for stdio\nin `mcp_servers.notion`',
          'no rollout found for thread id thread-old'
        ][Math.min(resumes, 3) - 1]
        throw new CodexAppServerRequestError(
          method,
          -32600,
          `codex app-server ${method} failed: ${text}`,
          text
        )
      }
      return undefined
    })
    const { start, openInput } = context(server.connection, 'thread-old', {
      supersedeIfUnsaved: true
    })
    await expect(openCodexStructuredSession(start, openInput)).rejects.toMatchObject({
      reason: 'savedConversationMissing'
    })
    expect(server.calls.map((call) => call.method)).toEqual(
      expect.arrayContaining(['thread/unarchive'])
    )
    // No replacement thread, so no link that supersedes the saved one.
    expect(server.calls.filter((call) => call.method === 'thread/start')).toEqual([])
    expect(start.setPrimaryThreadId).not.toHaveBeenCalled()
  })

  // Without them, a bot loses Orca's rules for good at the reopened chat's next compaction.
  it('gives a reopened thread its instructions, which Codex does not save', async () => {
    const server = codexAppServer({})
    await openCodexThread(
      server.connection,
      { cwd: '/work', resumeThreadId: 'thread-old', developerInstructions: 'You are Pip.' },
      null
    )
    expect(server.calls).toMatchObject([
      {
        method: 'thread/resume',
        params: { threadId: 'thread-old', developerInstructions: 'You are Pip.' }
      }
    ])
  })

  it.each([
    [
      'the default ChatGPT endpoint',
      { chatgpt_base_url: 'https://chatgpt.com/backend-api/' },
      true
    ],
    [
      'the default ChatGPT endpoint without a trailing slash',
      { chatgpt_base_url: 'https://chatgpt.com/backend-api' },
      true
    ],
    [
      'the FedRAMP ChatGPT endpoint',
      { chatgpt_base_url: 'https://gov.chatgpt.com/backend-api/' },
      true
    ],
    ['an openai_base_url override', { openai_base_url: 'https://proxy.example.test/v1' }, false],
    ['a chatgpt_base_url override', { chatgpt_base_url: 'https://proxy.example.test' }, false]
  ])('confirms the default OpenAI endpoint only with %s', async (_name, config, expected) => {
    const server = codexAppServer({}, false, (method) => {
      if (method === 'thread/start') {
        return { thread: { id: 'thread-new', turns: [] }, model: 'gpt', modelProvider: 'openai' }
      }
      if (method === 'config/read') {
        return { config }
      }
      return undefined
    })
    const opened = await openCodexThread(
      server.connection,
      { cwd: '/work', resumeThreadId: null },
      null
    )
    expect(opened.modelProviderDefaultEndpoint).toBe(expected)
  })

  it('leaves the OpenAI endpoint unconfirmed when config/read fails', async () => {
    const server = codexAppServer({}, false, (method) => {
      if (method === 'thread/start') {
        return { thread: { id: 'thread-new', turns: [] }, model: 'gpt', modelProvider: 'openai' }
      }
      if (method === 'config/read') {
        throw new Error('config/read failed')
      }
      return undefined
    })
    const opened = await openCodexThread(
      server.connection,
      { cwd: '/work', resumeThreadId: null },
      null
    )
    expect(opened.modelProviderDefaultEndpoint).toBeUndefined()
  })

  it('does not read config for a non-OpenAI model provider', async () => {
    const server = codexAppServer({}, false, (method) => {
      if (method === 'thread/start') {
        return { thread: { id: 'thread-new', turns: [] }, model: 'gpt', modelProvider: 'custom' }
      }
      return undefined
    })
    const opened = await openCodexThread(
      server.connection,
      { cwd: '/work', resumeThreadId: null },
      null
    )
    expect(opened.modelProviderDefaultEndpoint).toBeUndefined()
    expect(server.calls.filter((call) => call.method === 'config/read')).toEqual([])
  })
})

// A thread already loaded gets its older instructions back, so a claim here would leave the bot on
// an old SOUL.md and MEMORY.md after a compaction.
it.each([
  ['a new thread', null, {}, true],
  ['a thread resumed in its own new process', 'thread-1', {}, true],
  ['a new thread on a shared server', null, { sharedServer: true }, true],
  ['a thread resumed on a shared server', 'thread-1', { sharedServer: true }, false],
  ['a process kept over a restart', 'thread-1', { relay: { reattached: true } }, false],
  ['a kept run on a shared server', 'thread-1', { relay: { rebuilt: true } }, false]
])('says whether a compaction restores this launch: %s', async (_name, resumed, on, restores) => {
  const { connection } = codexAppServer({})
  const { start, openInput } = context(connection, resumed)
  const nothing = { endedWork: () => {}, openWork: () => {}, releaseOutput: async () => {} }
  Object.assign(start, { sharedServer: 'sharedServer' in on })
  Object.assign(connection, 'relay' in on ? { relay: { ...on.relay, ...nothing } } : {})
  const opened = await openCodexStructuredSession(start, openInput)
  expect(opened.promptAfterCompaction).toBe(restores ? 'opening-or-launch' : undefined)
})

it('falls back from disallowed auto/full-access at thread start and reports disallowed modes', async () => {
  const server = codexAppServer({}, false, (method) => {
    if (method === 'configRequirements/read') {
      return {
        requirements: {
          allowedApprovalPolicies: ['on-request'],
          allowedSandboxModes: ['read-only', 'workspace-write'],
          allowedApprovalsReviewers: ['user']
        }
      }
    }
    return undefined
  })
  const { start, openInput } = context(server.connection, null, {
    permissionPolicy: codexStructuredPermissionPolicy('auto')
  })
  const startInAuto = { ...start, input: { ...start.input, permissionMode: 'auto' as const } }
  await openCodexStructuredSession(startInAuto, openInput)

  const threadStart = server.calls.find((call) => call.method === 'thread/start')
  expect(threadStart?.params).toMatchObject({
    approvalPolicy: 'on-request',
    sandbox: 'read-only',
    approvalsReviewer: 'user'
  })
  const liveSession = startInAuto.sessions.get('s1')
  expect(liveSession?.permissions?.acquiredMode).toBe('ask')
  const liveOptions = await readLiveCodexSessionOptions(liveSession!, 2_000)
  expect(liveOptions.disallowedPermissionModes).toEqual(['auto', 'full-access'])
})
