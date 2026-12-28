import { afterEach, expect, it, vi } from 'vitest'
import { resolveOrchestrationTerminalHandle } from '../orchestration/identity/terminal-identity'
import { dropBorrowedPaneIdentity } from './claude-background-caller'
import type { RuntimeClient } from './client'
import { RuntimeClientError } from './connection/types'

afterEach(() => vi.unstubAllEnvs())

const PANE_IDENTITY = {
  ORCA_TERMINAL_HANDLE: 'term_a',
  ORCA_PANE_KEY: 'tab-a:leaf-a',
  ORCA_AGENT_PANE: 'tab-a:leaf-a',
  ORCA_TAB_ID: 'tab-a',
  ORCA_WORKTREE_ID: 'worktree-a',
  ORCA_WORKSPACE_ID: 'worktree-a'
}

async function identityAfter(
  extraEnv: Record<string, string>,
  reply: () => Promise<unknown>
): Promise<{ identity: Record<string, string | undefined>; asked: unknown[] }> {
  const env: NodeJS.ProcessEnv = { ...PANE_IDENTITY, PATH: '/bin', ...extraEnv }
  const asked: unknown[] = []
  const client = {
    call: async (method: string, params: unknown) => {
      asked.push([method, params])
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callers must survive any reply shape.
      return { id: '1', ok: true, result: await reply(), _meta: { runtimeId: 'r' } } as never
    }
  }
  await dropBorrowedPaneIdentity(env, async () => client)
  const { PATH, CLAUDE_JOB_DIR: _job, CLAUDE_CODE_SESSION_ID: _session, ...identity } = env
  expect(PATH).toBe('/bin')
  return { identity, asked }
}

function resolveCaller(): Promise<string | undefined> {
  // The folder's only terminal may be another agent's, so it must not be guessed.
  const onlyTerminal = { call: async () => ({ result: { handle: 'term_other' } }) }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: caller resolution uses only call().
  const client = onlyTerminal as unknown as RuntimeClient
  return resolveOrchestrationTerminalHandle(new Map(), '/repo', client, 'terminal')
}

const JOB = { CLAUDE_JOB_DIR: '/home/u/.claude/jobs/1', CLAUDE_CODE_SESSION_ID: 'session-b' }

it('keeps the pane identity unless a Claude background session runs outside that pane', async () => {
  const foreground = await identityAfter({ CLAUDE_CODE_SESSION_ID: 'session-b' }, async () => ({}))
  expect(foreground).toEqual({ identity: PANE_IDENTITY, asked: [] })

  const ownPane = await identityAfter(JOB, async () => ({ conversationCameFromPane: true }))
  expect(ownPane).toEqual({
    identity: PANE_IDENTITY,
    asked: [['terminal.resolvePane', { paneKey: 'tab-a:leaf-a', conversationId: 'session-b' }]]
  })
})

it.each([
  ['another pane started the daemon', async () => ({ conversationCameFromPane: false })],
  ['an older Orca ignores the question', async () => ({ terminal: { handle: 'term_a' } })],
  ['the pane is gone', () => Promise.reject(new Error('terminal_not_found'))]
])('drops the whole inherited identity when %s', async (_case, reply) => {
  vi.stubEnv('ORCA_TERMINAL_HANDLE', undefined)
  expect((await identityAfter(JOB, reply)).identity).toEqual({})
  await expect(resolveCaller()).rejects.toMatchObject({ code: 'no_active_sender_terminal' })
})

it('reports the outage, not a missing identity, when Orca never answered', async () => {
  vi.stubEnv('ORCA_TERMINAL_HANDLE', undefined)
  const outage = new RuntimeClientError('runtime_unavailable', 'Orca is restarting.', {
    restarting: true
  })
  expect((await identityAfter(JOB, () => Promise.reject(outage))).identity).toEqual({})
  await expect(resolveCaller()).rejects.toBe(outage)
})
