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

const claude = vi.hoisted((): { ask: unknown; called: string[]; userId: string } => ({
  ask: undefined,
  called: [],
  userId: 'user-1'
}))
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
          const organization = { id: 'org-1', name: 'Example' }
          return { structuredContent: { user: { id: claude.userId, organization } } }
        }
      }
    }
  }
}))
afterAll(closeClaudeLinearSession)

it('can run only tools that read, even when Linear offers more', async () => {
  await withClaudeLinear(async (call) => {
    for (const tool of WRITES) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the type forbids these names; this checks the running code does too.
      await expect(call(tool as 'ListIssues', {})).rejects.toThrow('does not offer this')
    }
  })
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
  })
  await withClaudeLinear(async (call, { id }) => {
    expect(id).toBe('user-2')
    await call('ListIssues', {})
  })
})
