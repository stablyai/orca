import { TAB_STRIP_GAP_PX } from './tab-strip-pill-metrics'
import { getSlots } from './tab-strip-slot-geometry'

const CLOSE_IDLE_MS = 600

export function bindTabStripCloseWidths(
  strip: HTMLElement,
  onResize: () => void
): { onClose: () => void; release: () => void; dispose: () => void } {
  let widths: number[] | null = null
  let closingSlot: Element | null = null
  let scrollLeftBeforeClose = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  const release = (): void => {
    if (!widths) {
      return
    }
    clearTimeout(timer)
    widths = null
    closingSlot = null
    for (const slot of getSlots(strip)) {
      slot.style.minWidth = ''
      slot.style.maxWidth = ''
      slot.style.marginRight = ''
    }
  }

  const finish = (): void => {
    if (widths) {
      release()
      onResize()
    }
  }

  const capture = (event: MouseEvent): void => {
    const target = event.target
    if (!(target instanceof Element)) {
      return
    }
    const closes =
      (event.button === 0 && event.detail > 0 && target.closest('[data-tab-close-button]')) ||
      (event.button === 1 && target.closest('[data-closes-on-middle-click="true"]'))
    if (!closes) {
      finish()
      return
    }
    if (!widths) {
      // Virtualized tabs already stay at the overflow floor.
      if (strip.querySelector('[data-tab-strip-gap], [data-tab-rename-input]')) {
        return
      }
      widths = getSlots(strip).map((slot) => slot.getBoundingClientRect().width)
    }
    closingSlot = target.closest('[data-tab-strip-slot]')
    scrollLeftBeforeClose = strip.scrollLeft
    clearTimeout(timer)
    timer = setTimeout(finish, CLOSE_IDLE_MS)
  }

  strip.addEventListener('click', capture, true)
  strip.addEventListener('auxclick', capture, true)
  strip.addEventListener('pointerleave', finish)
  strip.addEventListener('wheel', finish)

  return {
    onClose() {
      if (!widths) {
        return
      }
      const slots = getSlots(strip)
      const last = slots.at(-1)
      // A shortcut or remote close can arrive while a click is awaiting confirmation.
      if (!last || !closingSlot || strip.contains(closingSlot)) {
        release()
        return
      }
      closingSlot = null
      // A shorter title must inherit the previous tab's close target.
      for (const [index, slot] of slots.entries()) {
        const width = `${widths[index]}px`
        slot.style.minWidth = width
        slot.style.maxWidth = width
      }
      // Keep the scroll range and the new-tab button in place during repeated clicks.
      const freed = widths
        .slice(slots.length)
        .reduce((sum, width) => sum + width + TAB_STRIP_GAP_PX, 0)
      last.style.marginRight = `${freed}px`
      // Removing the slot may have clamped the offset before the margin restored the range.
      if (scrollLeftBeforeClose !== 0) {
        strip.scrollLeft = scrollLeftBeforeClose
      }
    },
    release,
    dispose() {
      release()
      strip.removeEventListener('click', capture, true)
      strip.removeEventListener('auxclick', capture, true)
      strip.removeEventListener('pointerleave', finish)
      strip.removeEventListener('wheel', finish)
    }
  }
}
