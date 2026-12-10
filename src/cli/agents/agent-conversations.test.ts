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

it('rejects empty --state instead of listing unfiltered agents', async () => {
  const client = new RuntimeClient('/tmp/orca-unused', 1_000, null, null)
  const call = vi.spyOn(client, 'call')

  await expect(
    AGENT_CONVERSATION_HANDLERS['agent list']!({
      flags: new Map<string, string | boolean>([['state', '']]),
      client,
      cwd: '/',
      json: false
    })
  ).rejects.toThrow('--state must be one of: working, blocked, waiting, done.')

  expect(call).not.toHaveBeenCalled()
})
