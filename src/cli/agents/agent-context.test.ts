import { afterEach, expect, it, vi } from 'vitest'
import { AGENT_CONVERSATION_HANDLERS } from './agent-conversations'

const CALLER = '3540ecf3-47c3-4876-b825-81bf5d6b3595'

function host() {
  const call = vi.fn(async (_method: string, _params: unknown) => ({
    id: 'rpc-1',
    ok: true,
    result: {
      orcaSessionId: CALLER,
      agent: 'claude',
      contextTokens: 400_000,
      windowTokens: 1_000_000,
      percentage: 40,
      source: 'estimate',
      measuredAt: 0
    },
    _meta: { runtimeId: 'runtime-1' }
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only call
  return { call, client: { call } as never }
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it('without an ID, asks for the chat that runs the command', async () => {
  vi.stubEnv('ORCA_AGENT_SESSION_ID', CALLER)
  vi.spyOn(process.stdout, 'write').mockReturnValue(true)
  const { call, client } = host()

  await AGENT_CONVERSATION_HANDLERS['agent context']!({
    flags: new Map(),
    client,
    cwd: '/',
    json: true
  })

  expect(call).toHaveBeenCalledWith('agent.context', { id: CALLER })
})

it('without an ID outside a chat, refuses before asking the host', async () => {
  vi.stubEnv('ORCA_AGENT_SESSION_ID', '')
  const { call, client } = host()

  await expect(
    AGENT_CONVERSATION_HANDLERS['agent context']!({
      flags: new Map(),
      client,
      cwd: '/',
      json: true
    })
  ).rejects.toThrow(/orca_session_id/)
  expect(call).not.toHaveBeenCalled()
})
