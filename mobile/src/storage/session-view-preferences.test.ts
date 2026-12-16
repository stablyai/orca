import { afterEach, expect, it, vi } from 'vitest'
import { loadSessionViewOverrides, updateSessionViewOverride } from './session-view-preferences'
import { PAGE_STORAGE_MAX_VALUE_CHARS } from '../mobile-web-shell/page-storage/page-storage-keys'

const stored = new Map<string, string>()
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => stored.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      stored.set(key, value)
    })
  }
}))

afterEach(() => {
  stored.clear()
})

async function writeOverrides(count: number, idOf: (index: number) => string) {
  for (let index = 0; index < count; index += 1) {
    await updateSessionViewOverride('host', 'worktree', idOf(index), 'terminal')
  }
}

it('drops the oldest per-tab choices beyond the cap and keeps a re-chosen tab', async () => {
  await writeOverrides(100, (index) => `tab-${index}`)
  await updateSessionViewOverride('host', 'worktree', 'tab-0', 'chat')
  await writeOverrides(50, (index) => `tab-${100 + index}`)

  const overrides = await loadSessionViewOverrides('host', 'worktree')
  expect(overrides.size).toBe(100)
  expect(overrides.get('tab-0')).toBe('chat')
  expect(overrides.has('tab-1')).toBe(false)
  expect(overrides.has('tab-50')).toBe(false)
  expect(overrides.get('tab-51')).toBe('terminal')
  expect(overrides.get('tab-149')).toBe('terminal')
})

it('keeps the stored map under the page-storage cap with long tab ids', async () => {
  const longId = (index: number) => `${index}-${'x'.repeat(400)}`
  await writeOverrides(60, longId)

  const raw = [...stored.values()][0]
  expect(raw.length).toBeLessThanOrEqual(PAGE_STORAGE_MAX_VALUE_CHARS)
  const overrides = await loadSessionViewOverrides('host', 'worktree')
  expect(overrides.get(longId(59))).toBe('terminal')
  expect(overrides.has(longId(0))).toBe(false)
})
