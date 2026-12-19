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

it('preserves per-entry metadata in agent read JSON and leaves plain text unchanged', async () => {
  const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
  const entries = [
    {
      kind: 'message',
      role: 'user',
      text: 'Update?',
      id: 'u1',
      createdAt: 123,
      authorType: 'relay'
    },
    {
      kind: 'message',
      role: 'assistant',
      text: 'Done',
      id: 'a2',
      createdAt: 456,
      authorType: 'bot'
    }
  ]
  vi.spyOn(client, 'call').mockResolvedValue({
    id: 'req_read',
    ok: true,
    result: {
      orcaSessionId: 's1',
      kind: 'chat',
      agent: 'codex',
      source: 'chat',
      entries,
      limited: false
    },
    _meta: { runtimeId: 'rt_test' }
  })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const context = { flags: new Map([['id', 's1']]), client, cwd: '/' }

  await AGENT_CONVERSATION_HANDLERS['agent read']!({ ...context, json: true })
  expect(JSON.parse(String(log.mock.calls[0]?.[0])).result.entries).toEqual(entries)

  await AGENT_CONVERSATION_HANDLERS['agent read']!({ ...context, json: false })
  expect(log.mock.calls[1]?.[0]).toBe('user: Update?\nassistant: Done')
})
