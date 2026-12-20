import { expect, it, vi } from 'vitest'
import { setBotPinnedAt } from './bot-catalog'
import { readHostBots } from './bot-catalog-snapshot'
import { refreshBotHost } from './bot-host-refresh'
import { createPinSaves, withFailedPinReverted } from './bot-pin-revert'

const host = vi.hoisted(() => ({ pinnedAt: undefined as number | undefined }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string) => {
    if (method === 'bots.list') {
      return { bots: [{ id: 'a', members: [], pinnedAt: host.pinnedAt }] }
    }
    // The host saves the pin, then its answer is lost.
    host.pinnedAt = 5
    throw new Error('timed out')
  }
}))

type Row = { id: string; pinnedAt?: number }

/** setBotPinnedAt's failure path: what the list shows after `ticket`'s save failed. */
function afterFailure(
  saves: ReturnType<typeof createPinSaves>,
  ticket: ReturnType<ReturnType<typeof createPinSaves>['begin']>,
  shown: Row[],
  attempted: number | null
): Row[] {
  const failed = saves.failed(ticket)
  return (failed && withFailedPinReverted(shown, 'a', attempted, failed.previous)) ?? shown
}

it('puts a failed pin back to the host’s, when the refresh failed too', () => {
  const saves = createPinSaves()
  const pin = saves.begin('a', undefined)
  expect(afterFailure(saves, pin, [{ id: 'a', pinnedAt: 9 }], 9)).toEqual([{ id: 'a' }])
  const unpin = saves.begin('a', 4)
  expect(afterFailure(saves, unpin, [{ id: 'a' }], null)).toEqual([{ id: 'a', pinnedAt: 4 }])
})

it('never brings back a pin only shown, when Pin then Unpin both fail', () => {
  const saves = createPinSaves()
  // Unpinned on the host; Pin shows 9, then Unpin starts before Pin's save ends.
  const pin = saves.begin('a', undefined)
  const unpin = saves.begin('a', 9)
  // Pin fails first: the newer Unpin owns the row, so nothing moves.
  expect(afterFailure(saves, pin, [{ id: 'a' }], 9)).toEqual([{ id: 'a' }])
  // Unpin fails after a refresh showed the host's unpinned bot: it stays unpinned.
  expect(afterFailure(saves, unpin, [{ id: 'a' }], null)).toEqual([{ id: 'a' }])
})

it('puts back the pin a host confirmed while a later change was out', () => {
  const saves = createPinSaves()
  const pin = saves.begin('a', undefined)
  const unpin = saves.begin('a', 9)
  saves.saved(pin, 9)
  expect(afterFailure(saves, unpin, [{ id: 'a' }], null)).toEqual([{ id: 'a', pinnedAt: 9 }])
})

it('keeps the pin a later list read shows when the save’s answer is lost', async () => {
  await refreshBotHost('local')
  await expect(setBotPinnedAt(readHostBots('local')[0]!, 5)).rejects.toThrow('timed out')
  expect(readHostBots('local')[0]!.pinnedAt).toBe(5)
})
