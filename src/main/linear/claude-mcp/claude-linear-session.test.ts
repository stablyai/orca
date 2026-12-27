import { afterAll, expect, it, vi } from 'vitest'
import {
  closeClaudeLinearSession,
  renewClaudeLinearSession,
  withClaudeLinear
} from './claude-linear-session'

const READS = [
  'GetCurrentUser',
  'ListIssues',
  'RetrieveEntities',
  'SearchEntities',
  'ListProjects',
  'ListIssueViews',
  'ListProjectViews',
  'ListTeams',
  'ListTeamMembers',
  'ListIssueLabels'
]
const WRITES = ['UpdateIssue', 'CreateIssue', 'PostComment', 'CreateProject', 'DeleteIssue']

const claude = vi.hoisted(
  (): { ask: unknown; called: string[]; userId: string; hang: boolean } => ({
    ask: undefined,
    called: [],
    userId: 'user-1',
    hang: false
  })
)
vi.mock('../../credentials/orca-user-directory', () => ({
  orcaUserDir: () => '',
  ensureOrcaUserDir: async () => undefined
}))
vi.mock('./claude-linear-invocation', () => ({
  claudeLinearInvocation: async () => ({ command: 'claude', prefixArgs: [], env: {} })
}))
vi.mock('../../claude/claude-stream-json-connection', () => ({
  openClaudeStreamJsonConnection: async (_launch: unknown, handlers: { canUseTool: unknown }) => {
    claude.ask = handlers.canUseTool
    return {
      closed: false,
      close: async () => undefined,
      mcpServerStatus: async () => [
        {
          name: 'Linear',
          status: 'connected',
          tools: [...READS, ...WRITES].map((name) => ({ name }))
        }
      ],
      mcp: {
        callTool: async (name: string) => {
          claude.called.push(name)
          if (claude.hang) {
            return new Promise(() => {})
          }
          const organization = { id: 'org-1', name: 'Example' }
          return { structuredContent: { user: { id: claude.userId, organization } } }
        }
      }
    }
  }
}))
afterAll(closeClaudeLinearSession)
const connected = new AbortController().signal

it('can run only tools that read, even when Linear offers more', async () => {
  await withClaudeLinear(async (call) => {
    for (const tool of WRITES) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the type forbids these names; this checks the running code does too.
      await expect(call(tool as 'ListIssues', {})).rejects.toThrow('does not offer this')
    }
  }, connected)
  expect(claude.called).toEqual(['mcp__Linear__GetCurrentUser'])
  const ask = async (tool: string): Promise<unknown> =>
    typeof claude.ask === 'function' ? claude.ask(`mcp__Linear__${tool}`, {}) : undefined
  for (const tool of READS) {
    expect(await ask(tool)).toMatchObject({ behavior: 'allow' })
  }
  for (const tool of [...WRITES, 'BulkUpdateIssue']) {
    expect(await ask(tool)).toMatchObject({ behavior: 'deny' })
  }
})

it('stops a read when a new process is signed in as another user', async () => {
  await withClaudeLinear(async (call, { id }) => {
    expect(id).toBe('user-1')
    claude.userId = 'user-2'
    renewClaudeLinearSession()
    claude.called = []
    await expect(call('ListIssues', {})).rejects.toThrow('Could not read')
    expect(claude.called).toEqual(['mcp__Linear__GetCurrentUser'])
  }, connected)
  await withClaudeLinear(async (call, { id }) => {
    expect(id).toBe('user-2')
    await call('ListIssues', {})
  }, connected)
})

it('never sends a read that was cancelled while it waited for its turn', async () => {
  const cancelled = new AbortController()
  const running = new AbortController()
  await withClaudeLinear(async () => undefined, connected)
  claude.called = []
  claude.hang = true
  const list = (signal: AbortSignal) =>
    withClaudeLinear((call) => call('ListIssues', {}), signal).catch(String)
  const slow = Array.from({ length: 4 }, () => list(running.signal))
  await vi.waitFor(() => expect(claude.called).toHaveLength(4))
  const queued = vi.spyOn(cancelled.signal, 'addEventListener')
  const waiting = list(cancelled.signal)
  await vi.waitFor(() => expect(queued).toHaveBeenCalled())
  cancelled.abort(new Error('gave up'))
  expect(await waiting).toContain('gave up')
  claude.hang = false
  running.abort(new Error('gave up'))
  await Promise.all(slow)
  await list(connected)
  expect(claude.called).toHaveLength(5)
})

it('starts no new process for a read whose connection was withdrawn', async () => {
  const access = new AbortController()
  const read = withClaudeLinear(async (call) => {
    await call('ListIssues', {})
    access.abort(new Error('Not connected to Linear'))
    closeClaudeLinearSession()
    claude.called = []
    await call('ListIssues', {})
  }, access.signal)
  await expect(read).rejects.toThrow('Not connected')
  expect(claude.called).toEqual([])
})
