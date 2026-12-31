import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { resumeMobileStructuredAgentSession } from './mobile-structured-agent-session-launch'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

it('opens one chat for a closed terminal once a link that was gone for seconds is back', async () => {
  const back = Date.now() + 4_000
  const sessions = new Set<string>()
  const client = {
    sendRequest: async (_: string, params: { envelope: { sessionId: string } }) => {
      const { sessionId } = params.envelope
      sessions.add(sessionId)
      if (Date.now() < back) {
        throw new Error('connection lost')
      }
      return { id: 'rpc', ok: true, result: { ok: true, value: { sessionId } } }
    }
  }
  const result = resumeMobileStructuredAgentSession(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a create only sends requests.
    client as unknown as RpcClient,
    'worktree',
    'claude',
    { providerSessionId: 'conversation' }
  )
  await vi.advanceTimersByTimeAsync(6_000)
  expect(await result).toEqual({ kind: 'created', sessionId: [...sessions][0] })
  expect(sessions.size).toBe(1)
})
