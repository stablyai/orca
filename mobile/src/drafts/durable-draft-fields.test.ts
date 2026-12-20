import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  resetDurableDraftFieldsForTests,
  updateDurableDraftField,
  useDurableDraftField
} from './durable-draft-fields'
import { decodeDeviceStoreValue } from '../device-store/device-store-value-codec'
import { publishPageDeviceStore } from '../mobile-web-shell/bridge/page-storage/page-device-store'

function installStore() {
  const rows = new Map<string, string>()
  publishPageDeviceStore({
    available: () => true,
    read: async (_table, keys) => ({
      status: 'ok',
      values: keys.map((key) => rows.get(key) ?? null)
    }),
    write: async (_table, ops) => {
      for (const { key, value } of ops) {
        if (value === null) {
          rows.delete(key)
        } else {
          rows.set(key, value)
        }
      }
      return { written: true }
    }
  })
  return rows
}

afterEach(() => {
  resetDurableDraftFieldsForTests()
  publishPageDeviceStore(null)
  vi.useRealTimers()
})

describe('durable draft fields', () => {
  it('saves a later compressible value after an over-cap value', async () => {
    vi.useFakeTimers()
    const store = installStore()
    const key = 'draft:note'
    const save = async (value: string) => {
      updateDurableDraftField(key, 'body', value)
      await vi.advanceTimersByTimeAsync(250)
    }

    await save('short note')
    expect(decodeDeviceStoreValue(store.get(key)!)).toEqual({ body: 'short note' })

    let seed = 0x12345678
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
    const symbols = Array.from<string>({ length: 600_000 })
    for (let index = 0; index < 600_000; index += 1) {
      seed ^= seed << 13
      seed ^= seed >>> 17
      seed ^= seed << 5
      symbols[index] = alphabet[(seed >>> 0) % alphabet.length]!
    }
    const incompressible = symbols.join('')
    await save(incompressible)
    expect(store.has(key)).toBe(false)

    const compressible = 'Build output\n'.repeat(50_000)
    expect(JSON.stringify({ body: compressible }).length).toBeGreaterThan(
      JSON.stringify({ body: incompressible }).length
    )
    await save(compressible)
    expect(decodeDeviceStoreValue(store.get(key)!)).toEqual({ body: compressible })

    resetDurableDraftFieldsForTests()
    let recovered = ''
    function Draft() {
      ;[recovered] = useDurableDraftField(key, 'body')
      return null
    }
    let root: ReturnType<typeof create>
    await act(async () => {
      root = create(createElement(Draft))
      await Promise.resolve()
    })
    expect(recovered).toBe(compressible)
    await act(async () => root!.unmount())
  })
})
