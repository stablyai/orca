// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { UsagePercentageDisplay } from '../../../../src/shared/agent-usage/display/usage-percentage-display'

const KEY = 'orca:usagePercentageDisplay'

beforeEach(() => localStorage.clear())
afterEach(() => localStorage.clear())

async function openPreference() {
  vi.resetModules()
  const preference = await import('./usage-percentage-display-preference')
  const { createElement } = await import('react')
  const { act, create } = await import('react-test-renderer')
  const observed: UsagePercentageDisplay[] = []
  function Probe(): null {
    observed.push(preference.useUsagePercentageDisplay())
    return null
  }
  let tree: ReturnType<typeof create> | undefined
  await act(async () => {
    tree = create(createElement(Probe))
  })
  return {
    read: () => observed.at(-1),
    set: async (value: UsagePercentageDisplay) => {
      await act(async () => preference.setUsagePercentageDisplay(value))
    },
    close: () => act(() => tree?.unmount())
  }
}

it('persists both choices through AsyncStorage and restores them in a fresh module', async () => {
  const first = await openPreference()
  await first.set('remaining')
  expect(first.read()).toBe('remaining')
  expect(localStorage.getItem(KEY)).toBe('remaining')
  first.close()

  const reopened = await openPreference()
  expect(reopened.read()).toBe('remaining')
  await reopened.set('used')
  expect(localStorage.getItem(KEY)).toBe('used')
  reopened.close()

  const last = await openPreference()
  expect(last.read()).toBe('used')
  last.close()
})

it('keeps the last choice when rapid updates overlap the initial storage read', async () => {
  localStorage.setItem(KEY, 'used')
  vi.resetModules()
  const preference = await import('./usage-percentage-display-preference')
  preference.setUsagePercentageDisplay('remaining')
  preference.setUsagePercentageDisplay('used')
  preference.setUsagePercentageDisplay('remaining')
  const { act } = await import('react-test-renderer')
  await act(async () => {})
  expect(localStorage.getItem(KEY)).toBe('remaining')

  const reopened = await openPreference()
  expect(reopened.read()).toBe('remaining')
  reopened.close()
})
