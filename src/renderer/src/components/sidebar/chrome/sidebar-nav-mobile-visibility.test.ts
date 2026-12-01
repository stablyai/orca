import { describe, expect, it } from 'vitest'
import { shouldShowMobileButton } from './SidebarNav'

describe('sidebar Mobile item visibility', () => {
  it('stays hidden before settings load and when no choice is saved', () => {
    expect(shouldShowMobileButton(null)).toBe(false)
    expect(shouldShowMobileButton(undefined)).toBe(false)
    expect(shouldShowMobileButton({})).toBe(false)
  })

  it('follows a saved choice', () => {
    expect(shouldShowMobileButton({ showMobileButton: true })).toBe(true)
    expect(shouldShowMobileButton({ showMobileButton: false })).toBe(false)
  })
})
