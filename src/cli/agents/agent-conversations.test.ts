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

function clientAnswering(result: unknown): RuntimeClient {
  const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
  vi.spyOn(client, 'call').mockResolvedValue({
    id: 'req_agents',
    ok: true,
    result,
    _meta: { runtimeId: 'rt_test' }
  })
  return client
}

const CHAT_ROW = {
  orcaSessionId: 's1',
  kind: 'chat',
  agent: 'claude',
  nativeSessionId: '3f1c2a9e-7b4d-4e8a-9c21-5d6f7a8b9c0d',
  state: 'done',
  worktreeId: 'wt1',
  workspace: 'feature',
  paneKey: 'p1',
  title: null,
  lastAssistantMessage: null,
  updatedAt: 0
}

it("prints a listed agent's native id under its Orca id", async () => {
  const client = clientAnswering({
    agents: [CHAT_ROW, { ...CHAT_ROW, orcaSessionId: 's2', nativeSessionId: null }],
    truncated: false,
    hostScope: { omittedHostIds: [] }
  })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})

  await AGENT_CONVERSATION_HANDLERS['agent list']!({
    flags: new Map(),
    client,
    cwd: '/',
    json: false
  })

  const [first, second] = String(log.mock.calls[0]?.[0]).split('\n\n')
  expect(first.split('\n').slice(1)).toEqual([
    '  id: orca_session_id:s1',
    '  native id: 3f1c2a9e-7b4d-4e8a-9c21-5d6f7a8b9c0d'
  ])
  expect(second).not.toContain('native id')
})

it("shows a closed chat's native id", async () => {
  const client = clientAnswering({
    orcaSessionId: 's1',
    kind: 'chat',
    nativeSessionId: '3f1c2a9e-7b4d-4e8a-9c21-5d6f7a8b9c0d',
    places: []
  })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})

  await AGENT_CONVERSATION_HANDLERS['agent show']!({
    flags: new Map([['id', 'orca_session_id:s1']]),
    client,
    cwd: '/',
    json: false
  })

  expect(String(log.mock.calls[0]?.[0])).toBe(
    "Agent orca_session_id:s1 (chat) isn't open in any workspace right now.\n  native id: 3f1c2a9e-7b4d-4e8a-9c21-5d6f7a8b9c0d"
  )
})
