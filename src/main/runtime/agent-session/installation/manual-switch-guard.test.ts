import { rmSync } from 'node:fs'
import { afterEach, assert, expect, it, vi } from 'vitest'
import { manualSwitch, watchSelectionReceipts } from './manual-switch-offer'
import { fixture } from './manual-switch-offer.test-fixture'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

async function heldBatch(hang = false) {
  const f = await fixture(false, 'b')
  const entered = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const checked = Promise.withResolvers<void>()
  const moves: string[] = []
  watchSelectionReceipts(f.runtime, f.store, async (_, batch, counted) => {
    for (const id of ['one', 'two', 'three']) {
      batch.rows.set(id, async () => {
        if (counted) {
          checked.resolve()
          if (hang) {
            await finish.promise
          }
        }
        return {
          key: id,
          live: true,
          run: async () => {
            entered.resolve()
            await finish.promise
            moves.push(id)
            return 'assigned'
          }
        }
      })
    }
  })
  const offer = await f.list((await f.select('b')).manualSwitchId!)
  assert(offer.action === 'offer')
  return {
    ...f,
    entered,
    checked,
    finish,
    moves,
    start: () => f.answer(offer.offerId),
    status: (owner = 'desktop') =>
      manualSwitch(f.runtime, owner, {
        version: 1,
        provider: 'codex',
        accountId: 'b',
        statusId: offer.offerId
      }),
    close: () => {
      finish.resolve()
      rmSync(f.home, { recursive: true, force: true })
    }
  }
}

it('checks each confirmed chat again after a sign-in finishes', async () => {
  const h = await heldBatch()
  const signedIn = Promise.withResolvers<void>()
  try {
    const signIn = h.queue.person(() => signedIn.promise)
    await h.start()
    await h.checked.promise
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(h.moves).toEqual([])
    signedIn.resolve()
    await signIn
    h.finish.resolve()
    await vi.waitFor(() => expect(h.moves.sort()).toEqual(['one', 'three', 'two']))
  } finally {
    signedIn.resolve()
    h.close()
  }
})

it('refuses an automatic commit racing the first row and retries that row', async () => {
  const h = await heldBatch()
  try {
    const pick = h.queue.automaticSwitchIfIdle(async (current) => {
      await h.checked.promise
      if (!current()) {
        throw new Error('superseded')
      }
      return 'committed'
    })
    await h.start()
    await expect(pick).rejects.toMatchObject({ name: 'AccountMovesPending' })
    h.finish.resolve()
    await vi.waitFor(() => expect(h.moves).toHaveLength(3))
  } finally {
    h.close()
  }
})

it('keeps a held move counted after the receipt is cancelled', async () => {
  const h = await heldBatch()
  try {
    await h.start()
    await h.entered.promise
    await h.select(null)
    expect(h.queue.idle()).toBe(true)
    const pick = h.queue.automaticSwitchIfIdle(async () => 'picked')
    h.finish.resolve()
    await expect(pick).rejects.toMatchObject({ name: 'AccountMovesPending' })
    await vi.waitFor(() => expect(h.queue.movesFinished).toBeUndefined())
    expect(h.moves).toHaveLength(2)
  } finally {
    h.close()
  }
})

it.each([true, false])(
  'reports a bounded account wait or hung read to the answering desktop (read %s)',
  async (hang) => {
    const h = await heldBatch(hang)
    const gate = Promise.withResolvers<void>()
    try {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      if (!hang) {
        void h.queue.person(() => gate.promise)
      }
      await h.start()
      await h.checked.promise
      await vi.advanceTimersByTimeAsync(125_000)
      expect(h.queue.movesFinished).toBeUndefined()
      expect(await h.status('paired:elsewhere')).toEqual({ action: 'none' })
      expect(await h.status()).toEqual({
        action: 'progress',
        done: true,
        skipped: hang ? { 'read-failed': 3 } : { 'account-busy': 3 }
      })
      expect(h.moves).toEqual([])
    } finally {
      gate.resolve()
      h.close()
    }
  }
)
