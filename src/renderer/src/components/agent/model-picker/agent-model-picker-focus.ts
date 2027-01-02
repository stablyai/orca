import { useContext, useEffect, type KeyboardEvent } from 'react'
import { OverlayFocusScope } from '@/components/ui/use-overlay-focus-scope'
import { overlayFocusContains } from '@/lib/overlay-interaction/overlay-focus-ownership'

const TAB_STOPS = 'input, button, [role="slider"]'

export function useDismissModelPickerOutside(onClose: () => void): void {
  const menu = useContext(OverlayFocusScope)
  useEffect(() => {
    // A control can stop pointerdown before Radix sees it. The portaled setup belongs to this menu.
    const dismissOutside = ({ target }: PointerEvent): void => {
      const content = menu?.current
      if (
        content?.dataset.state === 'open' &&
        content.style.pointerEvents !== 'none' &&
        target instanceof Element &&
        target.closest('[data-agent-launch-picker-trigger]')?.getAttribute('aria-controls') !==
          content.id &&
        !overlayFocusContains(content, target)
      ) {
        onClose()
      }
    }
    document.addEventListener('pointerdown', dismissOutside, true)
    return () => document.removeEventListener('pointerdown', dismissOutside, true)
  }, [menu, onClose])
}

/** Moves Tab through the list's controls and then the card's, which is in a popover of its own. */
export function tabThroughModelPicker(
  event: KeyboardEvent,
  parts: readonly (HTMLElement | null)[]
): void {
  const stops = parts
    .flatMap((part) => [...(part?.querySelectorAll<HTMLElement>(TAB_STOPS) ?? [])])
    .filter((stop) => stop.tabIndex >= 0 && !stop.matches(':disabled, [aria-disabled="true"]'))
  const at = event.target instanceof HTMLElement ? stops.indexOf(event.target) : -1
  event.preventDefault()
  event.stopPropagation()
  const next = event.shiftKey ? Math.max(at, 0) - 1 : at + 1
  const stop = stops.at(next % stops.length)
  stop?.focus({ preventScroll: true })
  if (stop?.closest('[cmdk-list]')) {
    stop.scrollIntoView({ block: 'nearest' })
  }
}
