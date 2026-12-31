import { describe, expect, it } from 'vitest'
import type { BrowserGrabPayload } from '#shared/browser/element-grab/browser-grab-types'
import { grabToastMovedAway } from './grab-toast-scroll'

function payload(overrides: { fixed?: boolean } = {}): BrowserGrabPayload {
  const rect = { x: 10, y: 40, width: 100, height: 20 }
  return {
    page: {
      sanitizedUrl: 'https://example.test/',
      title: 'example',
      viewportWidth: 800,
      viewportHeight: 600,
      scrollX: 0,
      scrollY: 0,
      devicePixelRatio: 1,
      capturedAt: 'cap-1'
    },
    target: {
      rectPage: rect,
      rectViewport: rect,
      isFixed: overrides.fixed
    },
    nearbyText: [],
    ancestorPath: [],
    screenshot: null
  } as unknown as BrowserGrabPayload
}

const rect = { x: 10, y: 40, width: 100, height: 20 }

describe('grab toast scroll dismissal', () => {
  it('stays up when the guest has not moved since the pick', () => {
    expect(grabToastMovedAway(payload(), undefined)).toBe(false)
    expect(grabToastMovedAway(payload(), { scrollX: 0, scrollY: 0, target: rect })).toBe(false)
  })

  it('dismisses when the document scroll moved away from the capture scroll', () => {
    expect(grabToastMovedAway(payload(), { scrollX: 0, scrollY: 120 })).toBe(true)
    expect(grabToastMovedAway(payload(), { scrollX: 8, scrollY: 0 })).toBe(true)
  })

  it('dismisses on a guest scroll event, including an inner scroll container that keeps window scroll fixed', () => {
    expect(grabToastMovedAway(payload(), { scrollX: 0, scrollY: 0, scrolled: true })).toBe(true)
  })

  it('dismisses when the live element rect moved under an inner scroll', () => {
    expect(
      grabToastMovedAway(payload(), { scrollX: 0, scrollY: 0, target: { ...rect, y: 20 } })
    ).toBe(true)
  })

  it('keeps a fixed target on scroll, but still dismisses when its live rect moved', () => {
    expect(
      grabToastMovedAway(payload({ fixed: true }), { scrollX: 0, scrollY: 30, scrolled: true })
    ).toBe(false)
    expect(
      grabToastMovedAway(payload({ fixed: true }), {
        scrollX: 0,
        scrollY: 30,
        target: { ...rect, x: 30 }
      })
    ).toBe(true)
  })
})
