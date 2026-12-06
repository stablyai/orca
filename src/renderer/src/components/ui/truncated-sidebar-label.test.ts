import { describe, expect, it } from 'vitest'
import { isSidebarLabelTruncated } from './truncated-sidebar-label'

describe('isSidebarLabelTruncated', () => {
  it('detects horizontal overflow by default', () => {
    expect(isSidebarLabelTruncated({ clientWidth: 120, scrollWidth: 160 })).toBe(true)
    expect(isSidebarLabelTruncated({ clientWidth: 120, scrollWidth: 120 })).toBe(false)
  })

  it('ignores vertical-only overflow unless checkVerticalTruncation is opted in', () => {
    const verticallyClamped = {
      clientWidth: 160,
      scrollWidth: 160,
      clientHeight: 40,
      scrollHeight: 60
    }
    expect(isSidebarLabelTruncated(verticallyClamped)).toBe(false)
    expect(isSidebarLabelTruncated(verticallyClamped, { checkVerticalTruncation: false })).toBe(
      false
    )
    expect(isSidebarLabelTruncated(verticallyClamped, { checkVerticalTruncation: true })).toBe(true)
  })

  it('ignores 1px subpixel rounding when checkVerticalTruncation is enabled', () => {
    expect(
      isSidebarLabelTruncated(
        { clientWidth: 160, scrollWidth: 160, clientHeight: 40, scrollHeight: 41 },
        { checkVerticalTruncation: true }
      )
    ).toBe(false)
    expect(
      isSidebarLabelTruncated(
        { clientWidth: 160, scrollWidth: 160, clientHeight: 40, scrollHeight: 42 },
        { checkVerticalTruncation: true }
      )
    ).toBe(true)
  })
})
