// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { saveUsageOrder, useUsageOrder } from './use-usage-order'

const key = 'orca.statusBar.usageOrder'

afterEach(() => {
  cleanup()
  saveUsageOrder([])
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
