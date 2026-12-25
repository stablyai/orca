import { describe, expect, it } from 'vitest'
import { BotModelRelayStore, type ModelRelayStoreIo } from './bot-model-relay-store'

function memoryIo(initial?: string): ModelRelayStoreIo & { text: string | null; writes: number } {
  const io = {
    text: initial ?? null,
    writes: 0,
    read: () => io.text,
    write: async (text: string) => {
      io.text = text
      io.writes += 1
    }
  }
  return io
}

describe('BotModelRelayStore', () => {
  it('persists per-bot state, forgets deleted bots and survives corrupt files', async () => {
    const io = memoryIo()
    let now = 100
    const store = new BotModelRelayStore(io, () => now)
    store.update('bot-1', (state) => ({ ...state, activeSlot: 2, revision: 1 }))
    store.update('bot-2', (state) => ({ ...state, revision: 1 }))
    await store.flushed()
    expect(io.text).toContain('"bot-1"')
    expect(io.writes).toBeGreaterThan(0)

    const reopened = new BotModelRelayStore(io, () => now)
    expect(reopened.get('bot-1').activeSlot).toBe(2)
    expect(reopened.forget('bot-1')).toBe(true)
    expect(reopened.forget('bot-1')).toBe(false)
    await reopened.flushed()
    expect(io.text).not.toContain('"bot-1"')
    expect(reopened.get('bot-1')).toMatchObject({ activeSlot: 1, revision: 0 })

    const corrupt = new BotModelRelayStore(memoryIo('{not json'), () => now)
    expect(corrupt.get('bot-1')).toMatchObject({ activeSlot: 1 })
    now += 1
  })

  it('prunes state of bots that are no longer on the host', async () => {
    const io = memoryIo()
    const store = new BotModelRelayStore(io, () => 100)
    store.update('bot-a', (state) => ({ ...state, revision: 1 }))
    store.update('bot-b', (state) => ({ ...state, revision: 1 }))
    store.retain(new Set(['bot-a']))
    await store.flushed()
    expect(store.peek('bot-a')).toBeDefined()
    expect(store.peek('bot-b')).toBeUndefined()
  })
})
