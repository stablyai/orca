import { describe, expect, it } from 'vitest'
import { placeClosesSidebar } from './mobile-session-sidebar-places'

describe('placeClosesSidebar', () => {
  it('keeps an overlay sidebar open under a place that opens a page, so Back returns to it', () => {
    expect(placeClosesSidebar({ sidebarDocked: false, placeDocks: false })).toBe(false)
  })

  it('closes an overlay sidebar for a place that docks beside the session', () => {
    expect(placeClosesSidebar({ sidebarDocked: false, placeDocks: true })).toBe(true)
  })

  it('never closes a docked sidebar column', () => {
    expect(placeClosesSidebar({ sidebarDocked: true, placeDocks: true })).toBe(false)
    expect(placeClosesSidebar({ sidebarDocked: true, placeDocks: false })).toBe(false)
  })
})
