import { describe, expect, it, vi } from 'vitest'
import { sanitizeRightSidebarPlacement } from './ui-slice-hydration-right-sidebar-placement'
import { createUIStore, makePersistedUI } from './ui-slice-test-harness'

describe('sanitizeRightSidebarPlacement', () => {
  it('keeps a saved placement and top share', () => {
    expect(
      sanitizeRightSidebarPlacement({ rightSidebarPlacement: 'top', rightSidebarTopShare: 0.3 })
    ).toEqual({ rightSidebarPlacement: 'top', rightSidebarTopShare: 0.3 })
    expect(sanitizeRightSidebarPlacement({ rightSidebarPlacement: 'right' })).toEqual({
      rightSidebarPlacement: 'right',
      rightSidebarTopShare: 0.5
    })
    expect(sanitizeRightSidebarPlacement({ rightSidebarPlacement: 'auto' })).toEqual({
      rightSidebarPlacement: 'auto',
      rightSidebarTopShare: 0.5
    })
  })

  it('falls back to auto and half the height for missing or unknown values', () => {
    const fallback = { rightSidebarPlacement: 'auto', rightSidebarTopShare: 0.5 }
    expect(sanitizeRightSidebarPlacement({})).toEqual(fallback)
    expect(
      sanitizeRightSidebarPlacement({ rightSidebarPlacement: 'left', rightSidebarTopShare: '0.3' })
    ).toEqual(fallback)
    expect(
      sanitizeRightSidebarPlacement({
        rightSidebarPlacement: null,
        rightSidebarTopShare: Number.NaN
      })
    ).toEqual(fallback)
  })

  it('holds a top share above the stacked cap to 0.95', () => {
    for (const share of [0.96, 0.99, 0.999]) {
      expect(
        sanitizeRightSidebarPlacement({ rightSidebarTopShare: share }).rightSidebarTopShare
      ).toBe(0.95)
    }
    expect(sanitizeRightSidebarPlacement({ rightSidebarTopShare: 0.95 }).rightSidebarTopShare).toBe(
      0.95
    )
  })

  it('rejects a top share that would leave no panel or no workspace', () => {
    for (const share of [0, 1, -0.2, 1.5]) {
      expect(
        sanitizeRightSidebarPlacement({ rightSidebarTopShare: share }).rightSidebarTopShare
      ).toBe(0.5)
    }
  })
})

it('hydratePersistedUI restores a saved top placement and holds its share to the stacked cap', () => {
  vi.stubGlobal('window', { api: { ui: { set: vi.fn().mockResolvedValue(undefined) } } })
  try {
    const store = createUIStore()
    store
      .getState()
      .hydratePersistedUI(
        makePersistedUI({ rightSidebarPlacement: 'top', rightSidebarTopShare: 0.99 })
      )
    expect(store.getState().rightSidebarPlacement).toBe('top')
    expect(store.getState().rightSidebarTopShare).toBe(0.95)
  } finally {
    vi.unstubAllGlobals()
  }
})
