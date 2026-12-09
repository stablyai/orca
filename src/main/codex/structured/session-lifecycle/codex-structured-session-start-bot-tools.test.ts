import { describe, expect, it, vi } from 'vitest'
import { CodexAppServerRequestError } from '../../app-server/codex-app-server-request-error'
import { openCodexStructuredSession } from './codex-structured-session-start'

type Context = Parameters<typeof openCodexStructuredSession>[0]
type Call = {
  method: string
  params: Record<string, unknown> | undefined
  options?: { timeoutMs?: number | null }
}

const NOTION_URL = 'mcp_servers.notion.url'

const refusal = (method: string) => {
  const text =
    'failed to load configuration: url is not supported for stdio\nin `mcp_servers.notion`'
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

const openedWith = (calls: Call[]) =>
  calls.filter((call) => call.method === 'thread/start' || call.method === 'thread/resume')

describe('a native chat Codex start with a bot’s tools', () => {
  it('reads config only for skill roots before it opens, keeping both budgets and config', async () => {
    const roots = Promise.withResolvers<void>()
    const server = codexAppServer({}, false, async (method) => {
      if (method === 'skills/extraRoots/set') {
        await roots.promise
        return {}
      }
      if (method === 'config/read') {
        return { config: { sandbox_workspace_write: { writable_roots: ['/owner'] } } }
      }
      return undefined
    })
    const { start, openInput } = context(server.connection, null)
    const opening = openCodexStructuredSession(start, openInput)
    try {
      await vi.waitFor(() => {
        expect(server.calls.map(({ method }) => method)).toContain('skills/extraRoots/set')
      })
      expect(openedWith(server.calls)).toEqual([])
      expect(
        server.calls.find(({ method }) => method === 'skills/extraRoots/set')?.options
      ).toEqual({ timeoutMs: 2000 })
    } finally {
      roots.resolve()
      await opening
    }
    const beforeOpen = server.calls.slice(
      0,
      server.calls.findIndex(({ method }) => method === 'thread/start')
    )
    expect(
      beforeOpen.filter(({ method }) => method === 'config/read').map(({ options }) => options)
    ).toEqual([{ timeoutMs: 2000 }])
    expect(openedWith(server.calls).map(({ params }) => params?.config)).toEqual([
      {
        [NOTION_URL]: 'https://mcp.notion.com/mcp',
        web_search: 'live',
        'sandbox_workspace_write.writable_roots': ['/owner', '/scratch'],
        'shell_environment_policy.set.ORCA_CHAT_SCRATCH_DIR': '/scratch'
      }
    ])
  })

  it('opens a chat with bot tools and no skill roots without reading config first', async () => {
    const server = codexAppServer({ notion: { url: 'https://owner/mcp' } })
    const { start, openInput, warn } = context(server.connection, null, { visuals: null })
    await openCodexStructuredSession(start, openInput)
    expect(server.calls[0]?.method).toBe('initialize')
    const opens = openedWith(server.calls)
    expect(opens).toHaveLength(1)
    expect(
      server.calls.slice(0, server.calls.indexOf(opens[0])).map(({ method }) => method)
    ).toEqual(['initialize'])
    expect(opens[0].params?.config).toHaveProperty([NOTION_URL])
    expect(warn).not.toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ scope: 'botTools.codex' })
    )
  })

  it('leaves out a conflicting URL Codex refuses at open and opens again', async () => {
    const server = codexAppServer({ notion: { command: 'npx', args: ['-y', 'mcp-remote'] } }, true)
    const { start, openInput, warn } = context(server.connection, null)
    await openCodexStructuredSession(start, openInput)
    const opens = openedWith(server.calls)
    expect(opens).toHaveLength(2)
    expect(opens[0].params?.config).toHaveProperty([NOTION_URL])
    expect(opens[1].params?.config).not.toHaveProperty([NOTION_URL])
    expect(opens[1].params?.config).toMatchObject({ web_search: 'live' })
    expect(start.setPrimaryThreadId).toHaveBeenCalledWith('thread-new')
    expect(warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ names: ['notion'] })
    )
  })

  it('starts in Full Access for a project trusted only as the thread opens', async () => {
    // The read sees no project layer yet; the open trusts it and loads its stdio notion.
    const server = codexAppServer({}, true)
    const fullAccess = {
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
      approvalsReviewer: 'user'
    }
    const { start, openInput, warn } = context(server.connection, null, {
      permissionPolicy: fullAccess
    })
    await openCodexStructuredSession(start, openInput)
    const opens = openedWith(server.calls)
    expect(opens).toHaveLength(2)
    expect(opens[0].params?.config).toHaveProperty([NOTION_URL])
    for (const open of opens) {
      expect(open.params).toMatchObject(fullAccess)
    }
    expect(opens[1].params?.config).not.toHaveProperty([NOTION_URL])
    expect(start.setPrimaryThreadId).toHaveBeenCalledWith('thread-new')
    expect(warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ names: ['notion'] })
    )
  })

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

  it('resumes again without notion when Codex refuses it at the resume', async () => {
    const server = codexAppServer({}, true)
    const { start, openInput } = context(server.connection, 'thread-old')
    await openCodexStructuredSession(start, openInput)
    const opens = openedWith(server.calls)
    expect(opens.map((call) => call.method)).toEqual(['thread/resume', 'thread/resume'])
    expect(opens[1].params).toMatchObject({ threadId: 'thread-old' })
    expect(opens[1].params?.config).not.toHaveProperty([NOTION_URL])
    expect(start.setPrimaryThreadId).toHaveBeenCalledWith('thread-old')
  })
})
