// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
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
