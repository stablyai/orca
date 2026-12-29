// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { moveUsageProviderFirst, resetUsageOrder, useUsageOrder } from './use-usage-order'

const key = 'orca.statusBar.usageOrder'

afterEach(() => {
  cleanup()
  resetUsageOrder()
})

it('picks up moves and resets made by another window while the bar was unmounted', () => {
  const first = renderHook(useUsageOrder)
  first.unmount()
  localStorage.setItem(key, '["codex","claude"]')
  const moved = renderHook(useUsageOrder)
  expect(moved.result.current).toEqual(['codex', 'claude'])
  moved.unmount()
  localStorage.removeItem(key)
  expect(renderHook(useUsageOrder).result.current).toEqual([])
})

it('applies a move to the latest saved order before the storage event arrives', () => {
  const visible = ['claude', 'codex', 'gemini']
  localStorage.setItem(key, '["gemini","cursor","claude","codex"]')
  moveUsageProviderFirst('codex', visible)
  expect(localStorage.getItem(key)).toBe('["codex","gemini","cursor","claude"]')

  localStorage.removeItem(key)
  moveUsageProviderFirst('codex', visible)
  expect(localStorage.getItem(key)).toBe('["codex","claude","gemini"]')
})

it('keeps a move in this session when the storage write fails', () => {
  const saved = '["claude","codex"]'
  localStorage.setItem(key, saved)
  const write = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw new Error('quota exceeded')
  })
  try {
    moveUsageProviderFirst('codex', ['claude', 'codex'])
    expect(renderHook(useUsageOrder).result.current).toEqual(['codex', 'claude'])
    expect(localStorage.getItem(key)).toBe(saved)
  } finally {
    write.mockRestore()
  }
})

it('keeps a session reset when a delayed move arrives after a failed removal', () => {
  moveUsageProviderFirst('claude', ['claude', 'codex'])
  const bar = renderHook(useUsageOrder)
  localStorage.setItem(key, '["codex","claude"]')
  const remove = vi.spyOn(localStorage, 'removeItem').mockImplementation(() => {
    throw new Error('storage unavailable')
  })
  try {
    act(() => {
      resetUsageOrder()
      window.dispatchEvent(
        new StorageEvent('storage', { key, newValue: localStorage.getItem(key) })
      )
    })
    expect(bar.result.current).toEqual([])
    expect(localStorage.getItem(key)).toBe('["codex","claude"]')
  } finally {
    remove.mockRestore()
  }
})
