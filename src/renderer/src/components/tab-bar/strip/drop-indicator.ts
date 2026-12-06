export type DropIndicator = 'left' | 'right' | null

// Center the 2px blue insertion bar in the inter-pill gap (offset from the 1px border's padding box).
export function getDropIndicatorClasses(dropIndicator: DropIndicator): string {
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
 * An inactive tab's close button: only the active tab shows one. It stays in the layout (so activating never shifts
 * tabs) and in the focus order, appearing on keyboard focus; pointer presses pass through to select the tab.
 */
export const INACTIVE_TAB_CLOSE_BUTTON_CLASSES =
  'pointer-events-none opacity-0 text-muted-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:bg-muted focus-visible:text-foreground'
