export type DropIndicator = 'left' | 'right' | null

// Use a visible blue insertion cue above tab borders without changing layout.
export function getDropIndicatorClasses(dropIndicator: DropIndicator): string {
  if (dropIndicator === 'left') {
    return "before:absolute before:inset-y-0 before:left-0 before:w-[2px] before:bg-blue-500 before:z-10 before:content-['']"
  }
  if (dropIndicator === 'right') {
    return "after:absolute after:inset-y-0 after:right-0 after:w-[2px] after:bg-blue-500 after:z-10 after:content-['']"
  }
  return ''
}

// Keep the foreground marker above selection/unread layers; zero horizontal inset avoids scrollWidth jitter at the strip’s end.
// Every selected tab keeps its usual underline; an unfocused group mutes its token upstream.
export const ACTIVE_TAB_INDICATOR_CLASSES =
  'tab-active-indicator pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-tab-active-indicator z-20 group-data-[single-tab]/tab-strip:hidden [[data-split-group]_[data-single-tab]_&]:block [[data-unfocused-split-group]_&]:bg-tab-unfocused-active-foreground'

export function getTabRootStateClasses(isActive: boolean): string {
  return isActive
    ? 'bg-tab-active text-tab-active-foreground [[data-unfocused-split-group]_&]:text-tab-unfocused-active-foreground'
    : 'bg-tab-inactive text-tab-inactive-foreground hover:text-tab-active-foreground'
}

export function getTabStripBorderClasses(
  hasTabsToRight: boolean,
  options?: { includeTopBorder?: boolean }
): string {
  const includeTopBorder = options?.includeTopBorder ?? true
  return [
    includeTopBorder ? 'border-t' : '',
    'border-r border-border',
    hasTabsToRight ? '' : 'border-r-transparent'
  ]
    .filter(Boolean)
    .join(' ')
}
