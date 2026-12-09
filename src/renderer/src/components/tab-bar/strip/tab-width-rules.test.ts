import { expect, it } from 'vitest'
import { normalizeTabSizing } from '../../../../../shared/settings/tab-sizing'
import { overflowingTabsSitAtWindowSlot } from './tab-width-rules'

it('lets the strip window unmount tabs only while overflowing tabs sit at the window slot width', () => {
  expect(overflowingTabsSitAtWindowSlot(normalizeTabSizing({}))).toBe(true)
  expect(overflowingTabsSitAtWindowSlot(normalizeTabSizing({ tabSizingMinWidth: 144 }))).toBe(false)
})
