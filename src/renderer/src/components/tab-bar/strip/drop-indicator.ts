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

export function getTabRootStateClasses(
  isActive: boolean,
  options?: { agentDriving?: boolean }
): string {
  const agentDriving = options?.agentDriving === true
  const borderAndGlow = agentDriving
    ? 'border-[color:color-mix(in_srgb,var(--ai-action-accent)_55%,transparent)] shadow-[inset_0_0_8px_color-mix(in_srgb,var(--ai-action-accent)_38%,transparent)] forced-colors:border-dashed forced-colors:border-[Highlight]'
    : isActive
      ? 'border-transparent forced-colors:border-[Highlight]'
      : 'border-transparent'
  const focusClasses =
    '[&_[role=tab]]:outline-none has-[[role=tab]:focus-visible]:ring-1 has-[[role=tab]:focus-visible]:ring-ring forced-colors:has-[[role=tab]:focus-visible]:outline-solid! forced-colors:has-[[role=tab]:focus-visible]:outline-2! forced-colors:has-[[role=tab]:focus-visible]:outline-offset-1! forced-colors:has-[[role=tab]:focus-visible]:outline-[Highlight]!'
  return isActive
    ? `rounded-md border ${borderAndGlow} bg-pill-active-bg text-tab-active-foreground [[data-unfocused-split-group]_&]:bg-pill-active-bg-unfocused-group [[data-unfocused-split-group]_&]:text-pill-active-fg-unfocused-group forced-colors:outline-solid forced-colors:outline-2 ${agentDriving ? 'forced-colors:-outline-offset-4' : 'forced-colors:-outline-offset-2'} forced-colors:outline-[Highlight] ${focusClasses}`
    : `rounded-md border ${borderAndGlow} bg-pill-bg text-tab-inactive-foreground hover:bg-pill-hover-bg hover:text-tab-active-foreground ${focusClasses}`
}

/**
 * An inactive tab's close button: hidden at rest (keeping its layout slot so activating or hovering never shifts tabs),
 * shown on tab hover or keyboard focus. While hidden, pointer presses pass through to select the tab.
 */
export const INACTIVE_TAB_CLOSE_BUTTON_CLASSES =
  'pointer-events-none opacity-0 text-muted-foreground group-hover:pointer-events-auto group-hover:opacity-100 hover:bg-muted hover:text-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:bg-muted focus-visible:text-foreground'
