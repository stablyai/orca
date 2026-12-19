import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MessagesClient } from './mcp-client'
import { createOutbox, type OutboxEntry } from './outbox'

function fakes() {
  const network = { up: true, dropReplies: false }
  const received: string[] = []
  let saved: OutboxEntry[] | null = null
  const store = {
    load: async () => saved,
    save: async (entries: OutboxEntry[]) => {
      saved = entries
    }
  }
  const connect = async () => {
    if (!network.up) {
      throw new Error('ECONNREFUSED')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the outbox only calls sendMessage and close here
    return {
      sendMessage: async ({ text }: { text: string }) => {
        received.push(text)
        if (network.dropReplies) {
          throw new Error('socket hang up')
        }
        return { id: '1' }
      },
      close: async () => {}
    } as unknown as MessagesClient
  }
  return { network, received, store, connect }
}

const message = (text: string) => ({ kind: 'send' as const, to: 'architect', text })

describe('outbox', () => {
  afterEach(() => vi.useRealTimers())

  it('delivers everything written during a 30s drop exactly once, in order', async () => {
    vi.useFakeTimers()
    const { network, received, store, connect } = fakes()
    const outbox = createOutbox({ store, connect })
    network.up = false

    for (const text of ['one', 'two', 'three']) {
      expect(await outbox.submit('/hub', message(text))).toEqual({ status: 'queued' })
      await vi.advanceTimersByTimeAsync(10_000)
    }
    expect(received).toEqual([])
    expect((await outbox.status()).reconnecting).toBe(true)

    network.up = true
    await vi.advanceTimersByTimeAsync(60_000)

    expect(received).toEqual(['one', 'two', 'three'])
    expect(await outbox.status()).toEqual({ reconnecting: false, entries: [] })
    outbox.stop()
  })

  it('holds a send with no answer instead of repeating it, even after a restart', async () => {
    vi.useFakeTimers()
    const { network, received, store, connect } = fakes()
    const first = createOutbox({ store, connect })
    network.dropReplies = true
    expect(await first.submit('/hub', message('once'))).toEqual({ status: 'uncertain' })
    first.stop()

    network.dropReplies = false
    const restarted = createOutbox({ store, connect })
    await restarted.flush()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(received).toEqual(['once'])
    expect((await restarted.status()).entries.map((entry) => entry.state)).toEqual(['uncertain'])
    restarted.stop()
  })
})
