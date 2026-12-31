import { afterEach, describe, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { CHAT_COMMAND_SPECS } from '../specs/chat'
import { CHAT_HANDLERS } from './chat'

const SESSION_A = '11111111-1111-4111-8111-111111111111'
const SESSION_B = '22222222-2222-4222-8222-222222222222'
const PARENT_ID = '33333333-3333-4333-8333-333333333333'

function makeClient(
  handler: (method: string, params?: unknown) => Promise<{ ok: true; result: unknown }>,
  remote = false
): { client: RuntimeClient; call: ReturnType<typeof vi.spyOn> } {
  const client = new RuntimeClient('/tmp/orca-chat-cli-test', 5000, remote ? 'pair' : null)
  const call = vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
    const reply = await handler(String(method), params)
    return {
      ok: true as const,
      id: 'req-1',
      result: reply.result,
      _meta: { runtimeId: 'test-runtime' }
    }
  })
  return { client, call }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('orca chat list / archive / unarchive CLI', () => {
  it('registers command specs for list, archive, unarchive, and rename', () => {
    expect(CHAT_COMMAND_SPECS.map((spec) => spec.path.join(' '))).toEqual(
      expect.arrayContaining(['chat list', 'chat archive', 'chat unarchive', 'chat rename'])
    )
  })

  it('lists sidebar chat threads with --worktree and --include-archived and formats JSON and text', async () => {
    const chats = [
      {
        sessionId: SESSION_A,
        worktreeId: 'repo::/work/main',
        workspace: 'main',
        repo: 'orca',
        provider: 'claude',
        title: 'Main investigation',
        openTab: true,
        archived: false,
        ephemeral: false,
        launchedByAgent: false,
        parentSessionId: null,
        state: 'done',
        updatedAt: 2000,
        lastActivityAt: 2000
      },
      {
        sessionId: SESSION_B,
        worktreeId: 'repo::/work/main',
        workspace: 'main',
        repo: 'orca',
        provider: 'codex',
        title: 'Subtask worker',
        openTab: false,
        archived: true,
        archivedAt: 2500,
        ephemeral: true,
        launchedByAgent: true,
        parentSessionId: PARENT_ID,
        updatedAt: 1800,
        lastActivityAt: 1800
      }
    ]
    const { client, call } = makeClient(async (method, params) => {
      if (method === 'worktree.show') {
        expect(params).toEqual({ worktree: 'id:repo::/work/main', matchFolderWorkspaces: true })
        return { ok: true, result: { worktree: { id: 'repo::/work/main' } } }
      }
      if (method === 'agentSession.list') {
        return { ok: true, result: { chats } }
      }
      throw new Error(`Unexpected RPC ${method}`)
    })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await CHAT_HANDLERS['chat list']!({
      flags: new Map<string, string | boolean>([
        ['worktree', 'id:repo::/work/main'],
        ['include-archived', true]
      ]),
      client,
      cwd: '/work/main',
      json: true
    })

    expect(call).toHaveBeenCalledWith('agentSession.list', {
      worktreeId: 'repo::/work/main',
      includeArchived: true
    })
    const printedJson: unknown = JSON.parse(String(log.mock.calls[0]?.[0]))
    expect(printedJson).toMatchObject({ ok: true, result: { chats } })

    log.mockClear()
    await CHAT_HANDLERS['chat list']!({
      flags: new Map<string, string | boolean>(),
      client,
      cwd: '/work/main',
      json: false
    })
    expect(call).toHaveBeenLastCalledWith('agentSession.list', {})
    const text = String(log.mock.calls[0]?.[0])
    expect(text).toContain('Main investigation')
    expect(text).toContain(`orca_session_id:${SESSION_A}`)
    expect(text).toContain('Subtask worker')
    expect(text).toContain('closed')
    expect(text).toContain('archived')
    expect(text).toContain('ephemeral')
    expect(text).toContain('agent-launched')
    expect(text).toContain(PARENT_ID)
  })

  it('archives and unarchives chats by normalized session id and formats results', async () => {
    const { client, call } = makeClient(async (method) => {
      if (method === 'agentSession.archive') {
        return {
          ok: true,
          result: {
            sessionId: SESSION_A,
            worktreeId: 'repo::/work/main',
            archived: true,
            closed: true,
            alreadyArchived: false
          }
        }
      }
      if (method === 'agentSession.unarchive') {
        return {
          ok: true,
          result: {
            sessionId: SESSION_A,
            worktreeId: 'repo::/work/main',
            archived: false,
            alreadyUnarchived: false
          }
        }
      }
      throw new Error(`Unexpected RPC ${method}`)
    })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})

    await CHAT_HANDLERS['chat archive']!({
      flags: new Map<string, string | boolean>([['session', `orca_session_id:${SESSION_A}`]]),
      client,
      cwd: '/work/main',
      json: false
    })
    expect(call).toHaveBeenCalledWith('agentSession.archive', { sessionId: SESSION_A })
    expect(String(log.mock.calls[0]?.[0])).toContain(SESSION_A)
    expect(String(log.mock.calls[0]?.[0])).toContain('Archived')

    log.mockClear()
    await CHAT_HANDLERS['chat unarchive']!({
      flags: new Map<string, string | boolean>([
        ['session', `structured-agent-session-${SESSION_A}`]
      ]),
      client,
      cwd: '/work/main',
      json: true
    })
    expect(call).toHaveBeenLastCalledWith('agentSession.unarchive', { sessionId: SESSION_A })
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      ok: true,
      result: { sessionId: SESSION_A, archived: false, alreadyUnarchived: false }
    })
  })

  it('translates older-host, missing-session, and running-chat errors clearly', async () => {
    const missingMethod = makeClient(async () => {
      throw new RuntimeClientError('method_not_found', 'Method not found')
    })
    await expect(
      CHAT_HANDLERS['chat list']!({
        flags: new Map(),
        client: missingMethod.client,
        cwd: '/work',
        json: false
      })
    ).rejects.toMatchObject({ code: 'incompatible_runtime' })
    await expect(
      CHAT_HANDLERS['chat archive']!({
        flags: new Map([['session', SESSION_A]]),
        client: missingMethod.client,
        cwd: '/work',
        json: false
      })
    ).rejects.toMatchObject({ code: 'incompatible_runtime' })
    await expect(
      CHAT_HANDLERS['chat unarchive']!({
        flags: new Map([['session', SESSION_A]]),
        client: missingMethod.client,
        cwd: '/work',
        json: false
      })
    ).rejects.toMatchObject({ code: 'incompatible_runtime' })

    const running = makeClient(async () => {
      throw new RuntimeClientError('runtime_error', 'thread_running')
    })
    await expect(
      CHAT_HANDLERS['chat archive']!({
        flags: new Map([['session', SESSION_A]]),
        client: running.client,
        cwd: '/work',
        json: false
      })
    ).rejects.toMatchObject({
      code: 'thread_running',
      message: expect.stringContaining('running')
    })

    const unknown = makeClient(async () => {
      throw new RuntimeClientError('runtime_error', 'agent_session_identity_required')
    })
    await expect(
      CHAT_HANDLERS['chat archive']!({
        flags: new Map([['session', SESSION_B]]),
        client: unknown.client,
        cwd: '/work',
        json: false
      })
    ).rejects.toMatchObject({
      code: 'agent_session_identity_required',
      message: expect.stringContaining(SESSION_B)
    })
  })
})
