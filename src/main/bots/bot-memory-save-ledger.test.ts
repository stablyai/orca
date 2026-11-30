import { describe, expect, it } from 'vitest'
import {
  BOT_MEMORY_SAVE_LEDGER_LIMIT,
  BOT_MEMORY_SAVE_LEDGER_RETRY_MS,
  createBotMemorySaveLedger,
  type BotMemorySaveLedgerFile
} from './bot-memory-save-ledger'

function file(initial: string | null = null) {
  const state = {
    text: initial,
    failSaves: 0,
    failLoads: 0,
    loads: 0
  }
  const io: BotMemorySaveLedgerFile = {
    load: async () => {
      state.loads += 1
      if (state.failLoads > 0) {
        state.failLoads -= 1
        throw new Error('EIO')
      }
      return state.text
    },
    save: async (text) => {
      if (state.failSaves > 0) {
        state.failSaves -= 1
        throw new Error('ENOSPC')
      }
      state.text = text
    }
  }
  return { state, io }
}

describe('bot memory save ledger', () => {
  it('a failed disarm changes nothing, and a later write for another chat never carries it', async () => {
    const { state, io } = file()
    const ledger = createBotMemorySaveLedger(io)
    state.failSaves = 1
    await expect(ledger.write('a', { armed: false })).rejects.toThrow('ENOSPC')
    // Memory is what the file says: chat a is still armed.
    expect(await ledger.read('a')).toEqual({ armed: true })

    await ledger.write('b', { armed: false })
    expect(Object.keys(JSON.parse(state.text!))).toEqual(['b'])
    expect(await ledger.read('a')).toEqual({ armed: true })

    // Retrying the same disarm now lands.
    await ledger.write('a', { armed: false })
    expect(await ledger.read('a')).toEqual({ armed: false })
    expect(JSON.parse(state.text!).a.armed).toBe(false)
  })

  it('reads again after a failed first read instead of keeping saves off', async () => {
    let clock = 1_000
    const { state, io } = file(JSON.stringify({ a: { armed: false, at: 1 } }))
    const ledger = createBotMemorySaveLedger(io, () => clock)
    state.failLoads = 1
    expect(await ledger.read('a')).toBeNull()
    // Within the back-off the file is not read again.
    expect(await ledger.read('a')).toBeNull()
    expect(state.loads).toBe(1)
    clock += BOT_MEMORY_SAVE_LEDGER_RETRY_MS
    expect(await ledger.read('a')).toEqual({ armed: false })
    expect(state.loads).toBe(2)
  })

  it('stays closed on an unreadable file and refuses writes, so nothing is overwritten', async () => {
    const { state, io } = file('not json')
    const ledger = createBotMemorySaveLedger(io)
    expect(await ledger.read('a')).toBeNull()
    await expect(ledger.write('a', { armed: false })).rejects.toThrow('unreadable')
    expect(state.text).toBe('not json')
  })

  it('keeps at most the limit, dropping the oldest', async () => {
    const seeded = Object.fromEntries(
      Array.from({ length: BOT_MEMORY_SAVE_LEDGER_LIMIT }, (_, i) => [
        `s${i}`,
        { armed: false, at: i }
      ])
    )
    const { state, io } = file(JSON.stringify(seeded))
    const ledger = createBotMemorySaveLedger(io)
    await ledger.write('new', { armed: false })
    const kept = Object.keys(JSON.parse(state.text!))
    expect(kept).toHaveLength(BOT_MEMORY_SAVE_LEDGER_LIMIT)
    expect(kept).not.toContain('s0')
    expect(kept.at(-1)).toBe('new')
  })
})
