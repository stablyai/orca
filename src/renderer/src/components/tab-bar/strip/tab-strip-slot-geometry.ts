/** Strip slots exclude adjacent out-of-flow menu triggers. */
const SLOT_SELECTOR = '[data-tab-strip-slot]'
/** Marks the slot of the tab that renders active; it is sticky, so it docks to the edge it would scroll past. */
const DOCK_SELECTOR = '[data-active-tab-dock]'
const DOCK_DISABLED_ATTRIBUTE = 'data-active-tab-dock-disabled'

type ActiveTabDockSide = 'start' | 'end'

function readStripMetrics(strip: HTMLElement): {
  gap: number
  paddingLeft: number
  paddingRight: number
} {
  const style = getComputedStyle(strip)
  return {
    gap: Number.parseFloat(style.columnGap) || 0,
    paddingLeft: Number.parseFloat(style.paddingLeft) || 0,
    paddingRight: Number.parseFloat(style.paddingRight) || 0
  }
}

export function getTabStripSlots(strip: HTMLElement): HTMLElement[] {
  return Array.from(strip.querySelectorAll<HTMLElement>(`:scope > ${SLOT_SELECTOR}`))
}

function getSlotId(slot: HTMLElement): string {
  return slot.dataset.tabStripSlot ?? ''
}

function getActiveTabDock(strip: HTMLElement): HTMLElement | null {
  return strip.hasAttribute(DOCK_DISABLED_ATTRIBUTE)
    ? null
    : strip.querySelector<HTMLElement>(`:scope > ${DOCK_SELECTOR}`)
}

export function updateTabStripDockAttributes(strip: HTMLElement): void {
  const dock = strip.querySelector<HTMLElement>(`:scope > ${DOCK_SELECTOR}`)
  const { gap, paddingLeft, paddingRight } = readStripMetrics(strip)
  // Leave room for another tab beside the dock, or inactive tabs become unreachable.
  const disabled =
    dock !== null &&
    strip.clientWidth - paddingLeft - paddingRight < dock.getBoundingClientRect().width * 2 + gap
  strip.toggleAttribute(DOCK_DISABLED_ATTRIBUTE, disabled)
}

export function findTabStripSlot(strip: HTMLElement, tabId: string): HTMLElement | undefined {
  return getTabStripSlots(strip).find((slot) => getSlotId(slot) === tabId)
}

export function readTabStripSlotIds(strip: HTMLElement): ReadonlySet<string> {
  return new Set(getTabStripSlots(strip).map(getSlotId))
}

/** Viewport span of `slot`'s place in the tab order; only the dock is drawn anywhere else. */
function getSlotNaturalSpan(strip: HTMLElement, slot: HTMLElement): [number, number] {
  const rect = slot.getBoundingClientRect()
  if (!slot.matches(DOCK_SELECTOR)) {
    return [rect.left, rect.right]
  }
  const { gap, paddingLeft } = readStripMetrics(strip)
  let prev = slot.previousElementSibling
  // A windowed strip's spacer stands in for the unmounted tabs before it.
  while (prev && !prev.matches(`${SLOT_SELECTOR}, [data-tab-strip-gap]`)) {
    prev = prev.previousElementSibling
  }
  const left = prev
    ? prev.getBoundingClientRect().right + gap
    : strip.getBoundingClientRect().left + strip.clientLeft + paddingLeft - strip.scrollLeft
  return [left, left + rect.width]
}

/** Which edge `slot`'s place in the tab order is past; null when that place is on screen. */
function getSlotOffscreenSide(strip: HTMLElement, slot: HTMLElement): ActiveTabDockSide | null {
  const { paddingLeft, paddingRight } = readStripMetrics(strip)
  const viewLeft = strip.getBoundingClientRect().left + strip.clientLeft
  const [left, right] = getSlotNaturalSpan(strip, slot)
  if (left < viewLeft + paddingLeft - 1) {
    return 'start'
  }
  if (right > viewLeft + strip.clientWidth - paddingRight + 1) {
    return 'end'
  }
  return null
}

/** True when `el` belongs to the active tab and is drawn docked at an edge instead of its real spot. */
export function isDockedTabStripElement(strip: HTMLElement, el: Element): boolean {
  const dock = getActiveTabDock(strip)
  return dock !== null && dock.contains(el) && getSlotOffscreenSide(strip, dock) !== null
}

/** The first slot missing from `knownIds` that is off screen or covered by the active dock. */
export function findOffscreenOpenedTabStripSlot(
  strip: HTMLElement,
  knownIds: ReadonlySet<string>
): HTMLElement | undefined {
  const dock = getActiveTabDock(strip)
  return getTabStripSlots(strip).find((slot) => {
    if (knownIds.has(getSlotId(slot))) {
      return false
    }
    if (getSlotOffscreenSide(strip, slot) !== null) {
      return true
    }
    if (!dock || dock === slot) {
      return false
    }
    const dockSide = getSlotOffscreenSide(strip, dock)
    if (!dockSide) {
      return false
    }
    const { gap } = readStripMetrics(strip)
    const dockRect = dock.getBoundingClientRect()
    const slotRect = slot.getBoundingClientRect()
    return dockSide === 'start'
      ? slotRect.left < dockRect.right + gap - 1
      : slotRect.right > dockRect.left - gap + 1
  })
}

/** Reveal natural slot geometry instead of its sticky dock; reserve room for the active dock when both cannot fit. */
export function revealTabStripSlot(strip: HTMLElement, slot: HTMLElement): void {
  const { gap, paddingLeft, paddingRight } = readStripMetrics(strip)
  let [left, right] = getSlotNaturalSpan(strip, slot)
  const dock = getActiveTabDock(strip)
  const innerWidth = strip.clientWidth - paddingLeft - paddingRight
  if (dock && dock !== slot) {
    const [dockLeft, dockRight] = getSlotNaturalSpan(strip, dock)
    if (Math.max(right, dockRight) - Math.min(left, dockLeft) <= innerWidth) {
      left = Math.min(left, dockLeft)
      right = Math.max(right, dockRight)
    } else if (dockRight <= left) {
      left -= dockRight - dockLeft + gap
    } else if (dockLeft >= right) {
      right += dockRight - dockLeft + gap
    }
  }
  const viewLeft = strip.getBoundingClientRect().left + strip.clientLeft
  const viewStart = viewLeft + paddingLeft
  const viewEnd = viewLeft + strip.clientWidth - paddingRight
  if (left < viewStart) {
    strip.scrollLeft -= viewStart - left
  } else if (right > viewEnd) {
    strip.scrollLeft += Math.min(left - viewStart, right - viewEnd)
  }
}
