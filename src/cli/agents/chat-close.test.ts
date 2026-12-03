import { afterEach, describe, expect, it, vi } from 'vitest'
import { dispatch } from '../dispatch/dispatch'
import type { RuntimeClient } from '../runtime/client'
import { ORCA_AGENT_SESSION_ID_ENV } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'

afterEach(() => {
  vi.restoreAllMocks()
})

function clientRecordingCalls() {
  const call = vi.fn(async () => ({
    id: '1',
    ok: true,
    result: { ok: true },
    _meta: { runtimeId: 'r' }
  }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls `call` and reads `isRemote`.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler uses only `call`.
  const client = { call, isRemote: false } as unknown as RuntimeClient
  return { client, call }
}

describe('orca chat close', () => {
  it('closes the named chat through the same host close as its tab', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { client, call } = clientRecordingCalls()
    await dispatch(['chat', 'close'], {
      flags: new Map([['session', 'chat-session-1']]),
      client,
      cwd: '/',
      json: true
    })
    expect(call).toHaveBeenCalledTimes(1)
    expect(call).toHaveBeenCalledWith('agentSession.close', { sessionId: 'chat-session-1' })
  })

  it('never falls back to the chat it runs in', async () => {
    vi.stubEnv(ORCA_AGENT_SESSION_ID_ENV, 'this-chat')
    const { client, call } = clientRecordingCalls()
    await expect(
      dispatch(['chat', 'close'], { flags: new Map(), client, cwd: '/', json: true })
    ).rejects.toThrow()
    expect(call).not.toHaveBeenCalled()
    vi.unstubAllEnvs()
  })
})
