import { expect, it, vi } from 'vitest'
import { RuntimeClientError } from '../runtime/connection/types'
import { CHAT_HANDLERS, parseChatCloseSessionIds } from './chat'

const A = '3540ecf3-47c3-4876-b825-81bf5d6b3595'
const B = '0d6f3f0e-6b0d-4b8e-9d4c-3f2a1b0c9d8e'

it('strips the orca_session_id prefix and dedupes ids', () => {
  expect(parseChatCloseSessionIds(`orca_session_id:${A}, ${B},${A},`)).toEqual([A, B])
})

it('reports closed and not-found per id and exits 1 when any id is not closed', async () => {
  const call = vi.fn(async (_m: string, p: { sessionId: string }) => {
    if (p.sessionId === B) {
      throw new RuntimeClientError('runtime_error', 'agent_session_identity_required')
    }
    return { id: '1', ok: true, result: { ok: true } }
  })
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const prior = process.exitCode
  try {
    await CHAT_HANDLERS['chat close']!({
      flags: new Map<string, string | boolean>([['session', `orca_session_id:${A},${B}`]]),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handler reads only call
      client: { call } as never,
      cwd: '/',
      json: false
    })
    expect(call.mock.calls.map((c) => c[1])).toEqual([{ sessionId: A }, { sessionId: B }])
    expect(log.mock.calls.map((c) => c[0])).toEqual([`${A}: closed`, `${B}: not found`])
    expect(process.exitCode).toBe(1)
  } finally {
    process.exitCode = prior
    log.mockRestore()
  }
})
