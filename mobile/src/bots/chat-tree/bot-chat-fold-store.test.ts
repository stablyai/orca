// Guards against wiping saved bot chat folds when toggling before hydration or after a storage read error.
import { expect, it, vi } from 'vitest'

const KEY = 'orca.bots.chatFolds'
const INITIAL = '{"h\\u0000b\\u0000saved":"open","h\\u0000b\\u0000cleared":"folded"}'
const stored = new Map<string, string>()
let nextRead: (() => Promise<string | null>) | null = null

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => (nextRead ? nextRead() : (stored.get(key) ?? null)),
    setItem: async (key: string, value: string) => void stored.set(key, value)
  }
}))

const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

async function loadStore(initial?: string, read?: () => Promise<string | null>) {
  stored.clear()
  if (initial !== undefined) {
    stored.set(KEY, initial)
  }
  nextRead = read ?? null
  vi.resetModules()
  return (await import('./bot-chat-fold-store')).setBotChatFold
}

it('merges early toggles and keeps early clears absent while initial load is pending', async () => {
  let resolveRead: ((v: string | null) => void) | undefined
  const setFold = await loadStore(INITIAL, () => new Promise((r) => void (resolveRead = r)))
  setFold('h', 'b', 'early', 'open')
  setFold('h', 'b', 'cleared', null)
  await flush()
  expect(stored.get(KEY)).toBe(INITIAL)
  nextRead = null
  resolveRead?.(INITIAL)
  await flush()
  expect(stored.get(KEY)).toBe('{"h\\u0000b\\u0000saved":"open","h\\u0000b\\u0000early":"open"}')
})

it('preserves stored folds on transient read failure and flushes once storage recovers', async () => {
  const setFold = await loadStore(INITIAL, () => Promise.reject(new Error('read failed')))
  setFold('h', 'b', 'offline', 'open')
  setFold('h', 'b', 'cleared', null)
  await flush()
  expect(stored.get(KEY)).toBe(INITIAL)
  nextRead = null
  setFold('h', 'b', 'later', 'folded')
  await flush()
  expect(stored.get(KEY)).toBe(
    '{"h\\u0000b\\u0000saved":"open","h\\u0000b\\u0000offline":"open","h\\u0000b\\u0000later":"folded"}'
  )
})
