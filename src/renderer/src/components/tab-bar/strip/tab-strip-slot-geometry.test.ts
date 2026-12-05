// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import {
  findOffscreenOpenedTabStripSlot,
  isDockedTabStripElement,
  revealTabStripSlot,
  updateTabStripDockAttributes
} from './tab-strip-slot-geometry'
import { TAB_STRIP_GAP_PX, TAB_STRIP_INSET_PX } from './tab-strip-pill-metrics'
import { TAB_PILL_MIN_WIDTH_PX } from './tab-width-rules'

function rect(left: number, width: number): DOMRect {
  return {
    left,
    right: left + width,
    top: 0,
    bottom: 32,
    width,
    height: 32,
    x: left,
    y: 0,
    toJSON: () => ({})
  }
}

function makeStrip({
  clientWidth,
  scrollLeft,
  slots
}: {
  clientWidth: number
  scrollLeft: number
  slots: { id: string; width: number; activeDock?: boolean }[]
}): { strip: HTMLElement; elements: Map<string, HTMLElement> } {
  const strip = document.createElement('div')
  strip.style.paddingLeft = `${TAB_STRIP_INSET_PX}px`
  strip.style.paddingRight = `${TAB_STRIP_INSET_PX}px`
  strip.style.columnGap = `${TAB_STRIP_GAP_PX}px`
  Object.defineProperty(strip, 'clientWidth', { configurable: true, value: clientWidth })
  Object.defineProperty(strip, 'clientLeft', { configurable: true, value: 0 })
  strip.scrollLeft = scrollLeft
  strip.getBoundingClientRect = () => rect(0, clientWidth)

  const elements = new Map<string, HTMLElement>()
  let cursor = TAB_STRIP_INSET_PX
  for (const spec of slots) {
    const naturalLeft = cursor
    cursor += spec.width + TAB_STRIP_GAP_PX
    const slot = document.createElement('div')
    slot.dataset.tabStripSlot = spec.id
    if (spec.activeDock) {
      slot.dataset.activeTabDock = ''
    }
    // Live rect tracks strip.scrollLeft, matching browser layout as revealTabStripSlot scrolls.
    slot.getBoundingClientRect = () => rect(naturalLeft - strip.scrollLeft, spec.width)
    strip.appendChild(slot)
    elements.set(spec.id, slot)
  }
  document.body.appendChild(strip)
  return { strip, elements }
}

describe('tab-strip-slot-geometry inset edges', () => {
  it('treats slots inside the horizontal inset as offscreen and agrees with revealTabStripSlot', () => {
    // Strip width 240, inset 6 => padded viewport is [6, 234].
    // Slots: a=[6, 106], b=[112, 212], c=[218, 318].
    // At scrollLeft=3: a sits at [3, 103] (3px into the start inset), b at [109, 209].
    const { strip, elements } = makeStrip({
      clientWidth: 240,
      scrollLeft: 3,
      slots: [
        { id: 'a', width: 100, activeDock: true },
        { id: 'b', width: 100 },
        { id: 'c', width: 100 }
      ]
    })
    const slotA = elements.get('a')!
    const slotC = elements.get('c')!

    // Start inset: slot a's left edge (3) is inside the 6px start inset, so both dock and reveal agree.
    expect(isDockedTabStripElement(strip, slotA)).toBe(true)
    expect(findOffscreenOpenedTabStripSlot(strip, new Set(['b', 'c']))).toBe(slotA)

    revealTabStripSlot(strip, slotA)
    expect(strip.scrollLeft).toBe(0)
    expect(isDockedTabStripElement(strip, slotA)).toBe(false)
    expect(findOffscreenOpenedTabStripSlot(strip, new Set(['b', 'c']))).toBeUndefined()

    // End inset: scroll to 81 so slot c sits at [137, 237] — 3px past the 234px padded end edge
    // while still inside the 240px unpadded strip edge.
    strip.scrollLeft = 81
    expect(findOffscreenOpenedTabStripSlot(strip, new Set(['a', 'b']))).toBe(slotC)

    revealTabStripSlot(strip, slotC)
    expect(strip.scrollLeft).toBe(84)
    expect(findOffscreenOpenedTabStripSlot(strip, new Set(['a', 'b']))).toBeUndefined()

    strip.remove()
  })

  it('disables the sticky active dock only when another compact pill cannot fit beside it', () => {
    const minInnerWidth = TAB_PILL_MIN_WIDTH_PX * 2 + TAB_STRIP_GAP_PX
    const minClientWidth = minInnerWidth + TAB_STRIP_INSET_PX * 2
    const fits = makeStrip({
      clientWidth: minClientWidth,
      scrollLeft: 0,
      slots: [
        { id: 'a', width: TAB_PILL_MIN_WIDTH_PX, activeDock: true },
        { id: 'b', width: TAB_PILL_MIN_WIDTH_PX }
      ]
    })
    updateTabStripDockAttributes(fits.strip)
    expect(fits.strip.hasAttribute('data-active-tab-dock-disabled')).toBe(false)
    fits.strip.remove()

    const tooNarrow = makeStrip({
      clientWidth: minClientWidth - 1,
      scrollLeft: 0,
      slots: [
        { id: 'a', width: TAB_PILL_MIN_WIDTH_PX, activeDock: true },
        { id: 'b', width: TAB_PILL_MIN_WIDTH_PX }
      ]
    })
    updateTabStripDockAttributes(tooNarrow.strip)
    expect(tooNarrow.strip.hasAttribute('data-active-tab-dock-disabled')).toBe(true)
    tooNarrow.strip.remove()
  })
})
