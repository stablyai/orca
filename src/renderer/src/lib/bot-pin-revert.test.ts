import { expect, it, vi } from 'vitest'
import { setBotPinnedAt } from './bot-catalog'
import { readHostBots } from './bot-catalog-snapshot'
import { refreshBotHost } from './bot-host-refresh'

const host = vi.hoisted(() => ({
  list: vi.fn<() => Promise<unknown>>(),
  update: vi.fn<() => Promise<unknown>>()
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: (_target: unknown, method: string) =>
    method === 'bots.list' ? host.list() : host.update()
}))

const listing = (pinnedAt: number | undefined) => ({ bots: [{ id: 'a', members: [], pinnedAt }] })
const shown = () => readHostBots('local')[0]!

it('puts back the host’s pin, never one only shown, when Unpin then Pin both fail', async () => {
  // Pinned on the host, which can't be read again after this.
  host.list.mockResolvedValueOnce(listing(4)).mockRejectedValue(new Error('unreachable'))
  await refreshBotHost('local')
  const refusals: ((error: Error) => void)[] = []
  host.update.mockImplementation(() => new Promise((_, reject) => refusals.push(reject)))
  const unpin = setBotPinnedAt(shown(), null)
  // Pin starts before Unpin lands, from the unpinned row Unpin only showed.
  const pin = setBotPinnedAt(shown(), 9)
  refusals[0]!(new Error('refused'))
  await expect(unpin).rejects.toThrow('refused')
  refusals[1]!(new Error('refused'))
  await expect(pin).rejects.toThrow('refused')
  expect(shown().pinnedAt).toBe(4)
})

it('keeps the pin a later list read shows when the save’s answer is lost', async () => {
  let saved: number | undefined
  host.list.mockImplementation(async () => listing(saved))
  host.update.mockImplementation(async () => {
    // The host saves the pin, then its answer is lost.
    saved = 5
    throw new Error('timed out')
  })
  await refreshBotHost('local')
  await expect(setBotPinnedAt(shown(), 5)).rejects.toThrow('timed out')
  expect(shown().pinnedAt).toBe(5)
})
