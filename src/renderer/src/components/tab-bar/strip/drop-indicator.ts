import { TAB_STRIP_ORIENTATION, type TabStripOrientation } from './tab-strip-orientation'

/** `left` is before the tab and `right` after it in tab order, also when the strip runs vertically. */
export type DropIndicator = 'left' | 'right' | null

// Center the 2px blue insertion bar in the inter-pill gap (offset from the 1px border's padding box).
export function getDropIndicatorClasses(
  dropIndicator: DropIndicator,
  orientation: TabStripOrientation = TAB_STRIP_ORIENTATION.horizontal
): string {
  if (orientation === TAB_STRIP_ORIENTATION.vertical) {
    if (dropIndicator === 'left') {
      return "before:absolute before:inset-x-0 before:top-[calc(-1*(var(--tab-strip-gap)/2_+_2px))] before:h-[2px] before:rounded-full before:bg-blue-500 before:z-20 before:content-['']"
    }
    if (dropIndicator === 'right') {
      return "after:absolute after:inset-x-0 after:bottom-[calc(-1*(var(--tab-strip-gap)/2_+_2px))] after:h-[2px] after:rounded-full after:bg-blue-500 after:z-20 after:content-['']"
    }
    return ''
  }
  if (dropIndicator === 'left') {
    return "before:absolute before:inset-y-0 before:left-[calc(-1*(var(--tab-strip-gap)/2_+_2px))] before:w-[2px] before:rounded-full before:bg-blue-500 before:z-20 before:content-['']"
  }
  if (dropIndicator === 'right') {
    return "after:absolute after:inset-y-0 after:right-[calc(-1*(var(--tab-strip-gap)/2_+_2px))] after:w-[2px] after:rounded-full after:bg-blue-500 after:z-20 after:content-['']"
  }
  return ''
}

// Keep pills no-drag so the gaps above and below them inside the header strip remain window-draggable.
export function getTabRootStateClasses(isActive: boolean): string {
  const focusClasses =
    'focus:outline-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring forced-colors:focus-visible:outline-solid! forced-colors:focus-visible:outline-2! forced-colors:focus-visible:outline-offset-1! forced-colors:focus-visible:outline-[Highlight]!'
  return isActive
    ? `[-webkit-app-region:no-drag] rounded-md border border-transparent bg-pill-active-bg text-tab-active-foreground [[data-unfocused-split-group]_&]:bg-pill-active-bg-unfocused-group [[data-unfocused-split-group]_&]:text-pill-active-fg-unfocused-group forced-colors:border-[Highlight] forced-colors:outline-solid forced-colors:outline-2 forced-colors:-outline-offset-2 forced-colors:outline-[Highlight] ${focusClasses}`
    : `[-webkit-app-region:no-drag] rounded-md border border-transparent bg-pill-bg text-tab-inactive-foreground hover:bg-pill-hover-bg hover:text-tab-active-foreground ${focusClasses}`
}

/**
 * An inactive tab's close button: hidden at rest (keeping its layout slot so activating or hovering never shifts tabs),
 * shown on tab hover or keyboard focus. While hidden, pointer presses pass through to select the tab.
 */
export const INACTIVE_TAB_CLOSE_BUTTON_CLASSES =
  'pointer-events-none opacity-0 text-muted-foreground group-hover:pointer-events-auto group-hover:opacity-100 hover:bg-muted hover:text-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:bg-muted focus-visible:text-foreground'
