import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isRecord } from '#shared/validation/record'
import type { RuntimeClient } from '../../runtime/client'
import { ORCHESTRATION_HANDLERS } from '../orchestration-handlers'

const WORKSPACE_PATH = '/workspace/project'
const UNRELATED_TAB = 'term_unrelated'

type RecordedCall = { method: string; params: Record<string, unknown> }

function createWorkspaceRuntimeFixture() {
  const calls: RecordedCall[] = []
  const unreadByTerminal = new Map<string, string[]>([
    [UNRELATED_TAB, ['msg_for_unrelated_tab']],
    ['term_self', ['msg_for_self']],
    ['term_explicit', ['msg_for_explicit']]
  ])

  const call = async (method: string, rawParams?: unknown) => {
    const params: Record<string, unknown> = isRecord(rawParams) ? rawParams : {}
    calls.push({ method, params })
    if (method === 'worktree.list') {
      return {
        result: {
          worktrees: [{ id: 'wt_1', repoId: 'repo_1', path: WORKSPACE_PATH }]
        }
      }
    }
    if (method === 'terminal.resolveActive') {
      return { result: { handle: UNRELATED_TAB } }
    }
    if (method === 'terminal.resolveIdentity') {
      return { result: { identity: { live: true } } }
    }
    if (method === 'status.get') {
      return { result: { capabilities: ['orchestration.ask-returns-at-once.v1'] } }
    }
    if (method === 'orchestration.send') {
      return { result: { message: { id: 'msg_sent' } } }
    }
    if (method === 'orchestration.reply') {
      return { result: { message: { id: 'msg_reply' } } }
    }
    if (method === 'orchestration.ask') {
      return {
        result: {
          answer: null,
          messageId: 'msg_question',
          threadId: 'thread_1',
          timedOut: false,
          pending: true
        }
      }
    }
    if (method === 'orchestration.check') {
      const terminal = typeof params.terminal === 'string' ? params.terminal : 'session'
      const unread = unreadByTerminal.get(terminal) ?? []
      const consumed = params.peek === true || params.all === true ? [] : [...unread]
      if (consumed.length > 0) {
        unreadByTerminal.set(terminal, [])
      }
      return {
        result: {
          messages: consumed.map((id) => ({
            id,
            from_handle: 'term_coord',
            to_handle: terminal,
            subject: 'hello',
            body: 'body',
            type: 'status',
            priority: 'normal',
            read: 1,
            created_at: '2026-12-26T00:00:00.000Z'
          })),
          count: consumed.length
        }
      }
    }
    if (method === 'orchestration.runCreate') {
      return { result: { run: { id: 'run_1', objective: 'test', consumer_generation: 1 } } }
    }
    if (method === 'orchestration.runCurrent') {
      return { result: { run: params.from === UNRELATED_TAB ? { id: 'run_unrelated' } : null } }
    }
    if (method === 'orchestration.workerList') {
      return {
        result: {
          workers: [],
          counts: {},
          page: { hasMore: false, nextCursor: null }
        }
      }
    }
    throw new Error(`unexpected RPC method: ${method}`)
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: orchestration handlers read only isRemote, userDataPath, and call().
  const client = { isRemote: false, userDataPath: '/orca-data', call } as unknown as RuntimeClient
  return { client, calls, unreadByTerminal }
}

const CALLER_ENV_VARS = [
  'ORCA_TERMINAL_HANDLE',
  'ORCA_AGENT_SESSION_ID',
  'ORCA_STRUCTURED_SESSION',
  'ORCA_PANE_KEY',
  'ORCA_AGENT_PANE',
  'ORCA_WORKTREE_ID',
  'ORCA_WORKSPACE_ID',
  'CODEX_THREAD_ID'
] as const

beforeEach(() => {
  for (const key of CALLER_ENV_VARS) {
    vi.stubEnv(key, undefined)
  }
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('orchestration caller identity refuses folder/tab fallback (#84648)', () => {
  it('rejects send, reply, check, ask, and run-create without caller env or flags even when a tab is open in cwd, without consuming its mail', async () => {
    const { client, calls, unreadByTerminal } = createWorkspaceRuntimeFixture()

    await expect(
      ORCHESTRATION_HANDLERS['orchestration send']({
        flags: new Map<string, string | boolean>([
          ['to', 'term_target'],
          ['subject', 'ping'],
          ['body', 'hello']
        ]),
        client,
        cwd: WORKSPACE_PATH,
        json: true
      })
    ).rejects.toMatchObject({ code: 'no_active_sender_terminal' })

    await expect(
      ORCHESTRATION_HANDLERS['orchestration reply']({
        flags: new Map<string, string | boolean>([
          ['id', 'msg_1'],
          ['body', 'reply text']
        ]),
        client,
        cwd: WORKSPACE_PATH,
        json: true
      })
    ).rejects.toMatchObject({ code: 'no_active_sender_terminal' })

    await expect(
      ORCHESTRATION_HANDLERS['orchestration check']({
        flags: new Map<string, string | boolean>(),
        client,
        cwd: WORKSPACE_PATH,
        json: true
      })
    ).rejects.toMatchObject({ code: 'no_active_sender_terminal' })

    await expect(
      ORCHESTRATION_HANDLERS['orchestration ask']({
        flags: new Map<string, string | boolean>([['question', 'need input']]),
        client,
        cwd: WORKSPACE_PATH,
        json: true
      })
    ).rejects.toMatchObject({ code: 'no_active_sender_terminal' })

    await expect(
      ORCHESTRATION_HANDLERS['orchestration run-create']({
        flags: new Map<string, string | boolean>([['objective', 'ship fix']]),
        client,
        cwd: WORKSPACE_PATH,
        json: true
      })
    ).rejects.toMatchObject({ code: 'no_active_sender_terminal' })

    // No active-tab lookup or orchestration RPC ran, and the unrelated tab's mailbox stayed unread.
    expect(calls).toEqual([])
    expect(unreadByTerminal.get(UNRELATED_TAB)).toEqual(['msg_for_unrelated_tab'])
  })

  it('scopes worker-list to all runs instead of an unrelated open tab when no caller identity exists', async () => {
    const { client, calls } = createWorkspaceRuntimeFixture()

    await ORCHESTRATION_HANDLERS['orchestration worker-list']({
      flags: new Map<string, string | boolean>(),
      client,
      cwd: WORKSPACE_PATH,
      json: true
    })

    expect(calls).toEqual([
      {
        method: 'orchestration.workerList',
        params: {
          paginate: true,
          run: undefined,
          terminalState: undefined,
          on: undefined,
          cursor: undefined,
          limit: undefined
        }
      }
    ])
  })

  it('still accepts explicit --from / --terminal flags, ORCA_TERMINAL_HANDLE, and ORCA_AGENT_SESSION_ID', async () => {
    const explicitFixture = createWorkspaceRuntimeFixture()
    await ORCHESTRATION_HANDLERS['orchestration send']({
      flags: new Map<string, string | boolean>([
        ['from', 'term_explicit'],
        ['to', 'term_target'],
        ['subject', 'ping'],
        ['body', 'hello']
      ]),
      client: explicitFixture.client,
      cwd: WORKSPACE_PATH,
      json: true
    })
    await ORCHESTRATION_HANDLERS['orchestration check']({
      flags: new Map<string, string | boolean>([['terminal', 'term_explicit']]),
      client: explicitFixture.client,
      cwd: WORKSPACE_PATH,
      json: true
    })
    expect(
      explicitFixture.calls.map((c) => [c.method, c.params.from ?? c.params.terminal])
    ).toEqual([
      ['orchestration.send', 'term_explicit'],
      ['orchestration.check', 'term_explicit']
    ])
    expect(explicitFixture.unreadByTerminal.get('term_explicit')).toEqual([])
    expect(explicitFixture.unreadByTerminal.get(UNRELATED_TAB)).toEqual(['msg_for_unrelated_tab'])

    vi.stubEnv('ORCA_TERMINAL_HANDLE', 'term_self')
    const envHandleFixture = createWorkspaceRuntimeFixture()
    await ORCHESTRATION_HANDLERS['orchestration send']({
      flags: new Map<string, string | boolean>([
        ['to', 'term_target'],
        ['subject', 'from env'],
        ['body', 'hello']
      ]),
      client: envHandleFixture.client,
      cwd: WORKSPACE_PATH,
      json: true
    })
    await ORCHESTRATION_HANDLERS['orchestration check']({
      flags: new Map<string, string | boolean>(),
      client: envHandleFixture.client,
      cwd: WORKSPACE_PATH,
      json: true
    })
    await ORCHESTRATION_HANDLERS['orchestration run-create']({
      flags: new Map<string, string | boolean>([['objective', 'from env']]),
      client: envHandleFixture.client,
      cwd: WORKSPACE_PATH,
      json: true
    })
    expect(
      envHandleFixture.calls.map((c) => [c.method, c.params.from ?? c.params.terminal])
    ).toEqual([
      ['orchestration.send', 'term_self'],
      ['orchestration.check', 'term_self'],
      ['terminal.resolveIdentity', 'term_self'],
      ['status.get', undefined],
      ['orchestration.runCurrent', 'term_self'],
      ['orchestration.runCreate', 'term_self']
    ])
    expect(envHandleFixture.unreadByTerminal.get('term_self')).toEqual([])
    expect(envHandleFixture.unreadByTerminal.get(UNRELATED_TAB)).toEqual(['msg_for_unrelated_tab'])

    vi.stubEnv('ORCA_TERMINAL_HANDLE', undefined)
    vi.stubEnv('ORCA_AGENT_SESSION_ID', '55555555-5555-4555-8555-555555555555')
    const sessionFixture = createWorkspaceRuntimeFixture()
    await ORCHESTRATION_HANDLERS['orchestration reply']({
      flags: new Map<string, string | boolean>([
        ['id', 'msg_1'],
        ['body', 'from chat']
      ]),
      client: sessionFixture.client,
      cwd: WORKSPACE_PATH,
      json: true
    })
    await ORCHESTRATION_HANDLERS['orchestration ask']({
      flags: new Map<string, string | boolean>([['question', 'chat question']]),
      client: sessionFixture.client,
      cwd: WORKSPACE_PATH,
      json: true
    })
    expect(sessionFixture.calls.map((c) => [c.method, c.params.from])).toEqual([
      ['orchestration.reply', undefined],
      ['status.get', undefined],
      ['orchestration.ask', undefined]
    ])
  })
})
