import { afterEach, expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import { AGENT_CONVERSATION_HANDLERS } from './agent-conversations'

afterEach(() => {
  vi.restoreAllMocks()
})

it('does not split an emoji at the 200-code-unit last-reply cut', async () => {
  const a199 = 'a'.repeat(199)
  const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
  vi.spyOn(client, 'call').mockResolvedValue({
    id: 'req_agents',
    ok: true,
    result: {
      agents: [
        {
          orcaSessionId: 's1',
          kind: 'terminal',
          agent: 'codex',
          state: 'done',
          worktreeId: 'wt1',
          workspace: 'feature',
          paneKey: 'p1',
          title: null,
          lastAssistantMessage: `${a199}😀tail`,
          updatedAt: 0
        }
      ],
      truncated: false,
      hostScope: { omittedHostIds: [] }
    },
    _meta: { runtimeId: 'rt_test' }
  })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})

  await AGENT_CONVERSATION_HANDLERS['agent list']!({
    flags: new Map(),
    client,
    cwd: '/',
    json: false
  })

  expect(String(log.mock.calls[0]?.[0]).split('\n').at(-1)).toBe(`  last reply: ${a199}`)
})

it('focuses a chat session with optional --message and formats scrolled/fallback outcomes', async () => {
  const sessionId = '3540ecf3-47c3-4876-b825-81bf5d6b3595'
  const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
  const call = vi.spyOn(client, 'call').mockResolvedValueOnce({
    id: 'req_focus_1',
    ok: true,
    result: {
      orcaSessionId: sessionId,
      sessionId,
      worktreeId: 'wt-1',
      focused: true,
      scrolledToMessage: true
    },
    _meta: { runtimeId: 'rt_test' }
  })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})

  await AGENT_CONVERSATION_HANDLERS['agent focus']!({
    flags: new Map([
      ['id', `orca_session_id:${sessionId}`],
      ['message', 'msg-42']
    ]),
    client,
    cwd: '/',
    json: false
  })

  expect(call).toHaveBeenCalledWith('agent.focus', {
    id: `orca_session_id:${sessionId}`,
    messageId: 'msg-42',
    navigation: 'host'
  })
  expect(log).toHaveBeenCalledWith(
    `Focused chat orca_session_id:${sessionId} and scrolled to message msg-42.`
  )

  call.mockResolvedValueOnce({
    id: 'req_focus_2',
    ok: true,
    result: {
      orcaSessionId: sessionId,
      sessionId,
      worktreeId: 'wt-1',
      focused: true,
      scrolledToMessage: false
    },
    _meta: { runtimeId: 'rt_test' }
  })
  await AGENT_CONVERSATION_HANDLERS['agent focus']!({
    flags: new Map([
      ['id', `orca_session_id:${sessionId}`],
      ['message', 'msg-missing']
    ]),
    client,
    cwd: '/',
    json: false
  })
  expect(log).toHaveBeenLastCalledWith(
    `Focused chat orca_session_id:${sessionId} (message msg-missing was not found in the transcript).`
  )
})

it('rejects an empty --message flag in agent focus', async () => {
  const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
  await expect(
    AGENT_CONVERSATION_HANDLERS['agent focus']!({
      flags: new Map([
        ['id', 'orca_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595'],
        ['message', '']
      ]),
      client,
      cwd: '/',
      json: false
    })
  ).rejects.toMatchObject({ code: 'invalid_argument' })
})
