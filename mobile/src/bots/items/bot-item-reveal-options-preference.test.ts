import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import {
  BOT_ITEM_REVEAL_OPTIONS_AT_BOTTOM_KEY,
  normalizeBotItemRevealOptionsAtBottom,
  setBotItemRevealOptionsAtBottom,
  useBotItemRevealOptionsAtBottom
} from './bot-item-reveal-options-preference'

const storage = vi.hoisted(() => new Map<string, string>())
const shellStorage = vi.hoisted((): { current: Readonly<Record<string, string>> | null } => ({
  current: null
}))

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      storage.set(key, value)
    }),
    removeItem: vi.fn(async (key: string) => {
      storage.delete(key)
    })
  }
}))
vi.mock('../../platform/shell-storage/shell-storage', () => ({
  useShellStorage: () => shellStorage.current
}))

let renderer: ReactTestRenderer | null = null
let value = false

function Reader() {
  value = useBotItemRevealOptionsAtBottom()
  return null
}

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  shellStorage.current = null
  setBotItemRevealOptionsAtBottom(false)
  storage.clear()
})

it('normalizes stored values with false as the default', () => {
  expect(normalizeBotItemRevealOptionsAtBottom(undefined)).toBe(false)
  expect(normalizeBotItemRevealOptionsAtBottom(null)).toBe(false)
  expect(normalizeBotItemRevealOptionsAtBottom('false')).toBe(false)
  expect(normalizeBotItemRevealOptionsAtBottom('unexpected')).toBe(false)
  expect(normalizeBotItemRevealOptionsAtBottom('true')).toBe(true)
})

it('defaults to false and updates subscribers when toggled', () => {
  act(() => {
    renderer = create(createElement(Reader))
  })
  expect(value).toBe(false)

  act(() => {
    setBotItemRevealOptionsAtBottom(true)
  })
  expect(value).toBe(true)

  act(() => {
    setBotItemRevealOptionsAtBottom(false)
  })
  expect(value).toBe(false)
})

it('reads the mirrored value from shell storage when running inside a web-shell page', () => {
  shellStorage.current = { [BOT_ITEM_REVEAL_OPTIONS_AT_BOTTOM_KEY]: 'true' }
  act(() => {
    renderer = create(createElement(Reader))
  })
  expect(value).toBe(true)
})
