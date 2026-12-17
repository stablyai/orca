import { expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { CHAT_HANDLERS } from './chat'

const id = '550e8400-e29b-41d4-a716-446655440000'
function close(call: () => Promise<unknown>, session?: string) {
  const flags = new Map<string, string>()
  if (session !== undefined) {
    flags.set('session', session)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: close only consumes flags, client.call and json.
  return CHAT_HANDLERS['chat close']!({
    flags,
    client: { call },
    json: true
  } as unknown as HandlerContext)
}

it('never defaults to the invoking chat or sends a terminal handle', async () => {
  const call = vi.fn()
  await expect(close(call)).rejects.toThrow(/session/)
  await expect(close(call, 'term_12345678')).rejects.toThrow(/session/)
})

it('requires a matching guarded receipt even for a prefixed address', async () => {
  const call = vi.fn().mockResolvedValue({
    result: { ok: true, closed: true, sessionId: 'wrong-id', liveSessionId: id }
  })
  await expect(close(call, `orca_session_id:${id}`)).rejects.toMatchObject({
    code: 'close_unconfirmed'
  })
})
it('distinguishes an incompatible host from a busy chat refusal', async () => {
  const refuse = async (message: string) => {
    throw new RuntimeClientError('invalid_argument', message)
  }
  await expect(
    close(() => refuse('Invalid input: expected string, received undefined'), id)
  ).rejects.toMatchObject({ code: 'incompatible_runtime' })
  await expect(close(() => refuse('This chat is working.'), id)).rejects.toMatchObject({
    code: 'invalid_argument'
  })
})
