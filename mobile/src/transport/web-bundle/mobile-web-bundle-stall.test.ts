import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RpcClient } from '../rpc/rpc-client-contract'
import { nextStallCheck } from './mobile-web-bundle-stall'

beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }))
afterEach(() => vi.useRealTimers())

it('gives up on a window at 90 s however recently the link delivered something', () => {
  const startedAt = Date.now()
  let heardAt = startedAt
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check only asks when the client last heard anything.
  const client = { getLastInboundAt: () => heardAt } as unknown as RpcClient
  let next: ReturnType<typeof nextStallCheck> = { delayMs: 30_000, quietSince: startedAt }
  while (next !== null) {
    vi.advanceTimersByTime(next.delayMs)
    heardAt = Date.now() - 1_000
    next = nextStallCheck(client, next.quietSince, 0)
  }
  expect(Date.now() - startedAt).toBe(90_000)
})
