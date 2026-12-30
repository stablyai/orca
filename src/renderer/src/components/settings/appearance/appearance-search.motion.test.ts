import { describe, expect, it } from 'vitest'
import { getAppearancePaneSearchEntries } from './appearance-search'
import { getMotionPresetSearchEntry } from './appearance-theme-slot-search'

describe('appearance navigation search: motion preset entry', () => {
  it('includes the button motion entry only when presets or a selection exist', () => {
    const title = getMotionPresetSearchEntry().title
    expect(
      getAppearancePaneSearchEntries({ showMotionPreset: true }).some(
        (entry) => entry.title === title
      )
    ).toBe(true)
    expect(getAppearancePaneSearchEntries().some((entry) => entry.title === title)).toBe(false)
  })
})
