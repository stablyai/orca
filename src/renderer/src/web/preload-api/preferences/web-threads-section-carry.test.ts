import { expect, it } from 'vitest'
import { migrateStoredWebSettings } from './web-preference-normalization'

// Browsers keep the old flag forever, so a stale off must not hide Threads turned on since.
it('carries a retired Threads opt-in only while no section choice is saved', () => {
  for (const [experimentalThreadsView, saved, expected] of [
    [true, undefined, true],
    [true, false, false],
    [false, true, true]
  ] as const) {
    const stored = {
      experimentalThreadsView,
      ...(saved === undefined ? {} : { showThreadsSection: saved })
    }
    expect(migrateStoredWebSettings(stored).showThreadsSection).toBe(expected)
  }
  expect(migrateStoredWebSettings({ experimentalThreadsView: false })).not.toHaveProperty(
    'showThreadsSection'
  )
})
