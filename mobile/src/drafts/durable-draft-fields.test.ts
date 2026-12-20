import { afterEach, expect, it, vi } from 'vitest'
import { decodeDeviceStoreValue } from '../device-store/device-store-value-codec'
import { publishPageDeviceStore } from '../mobile-web-shell/bridge/page-storage/page-device-store'
import { resetDurableDraftFieldsForTests, updateDurableDraftField } from './durable-draft-fields'

afterEach(() => {
  resetDurableDraftFieldsForTests()
  publishPageDeviceStore(null)
  vi.useRealTimers()
})

function variedText(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_'
  let state = 913
  return Array.from({ length: 600_000 }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return alphabet.charAt(state >>> 26)
  }).join('')
}

it('persists a longer replacement when it fits after compression', async () => {
  vi.useFakeTimers()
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
  const key = 'workspace-note'
  const save = async (text: string) => {
    updateDurableDraftField(key, 'note', text)
    await vi.runAllTimersAsync()
  }

  await save('A saved note')
  expect(decodeDeviceStoreValue(rows.get(key) ?? '')).toEqual({ note: 'A saved note' })
  await save(variedText())
  expect(rows.has(key)).toBe(false)

  const replacement = 'Build output\n'.repeat(50_000)
  await save(replacement)
  const stored = rows.get(key)
  expect(stored).toBeDefined()
  expect(decodeDeviceStoreValue(stored ?? '')).toEqual({ note: replacement })
})
