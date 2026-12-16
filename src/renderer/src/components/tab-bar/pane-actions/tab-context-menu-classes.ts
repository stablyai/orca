import { cn } from '@/lib/class-names'

const shiftInward =
  'data-[side=left]:translate-x-(--menu-shift) data-[side=right]:-translate-x-(--menu-shift)'

// Radix flips the menu, but neither side of the click may fit.
export const TAB_CONTEXT_MENU_CLASS = cn(
  'max-w-[calc(100vw-1rem)] whitespace-nowrap',
  '[--menu-shift:max(0px,100%_-_var(--radix-context-menu-content-available-width)_+_4px)]',
  shiftInward
)

// Allow a small overlap with the parent before wrapping the submenu labels.
export const CLOSE_MULTIPLE_SUBMENU_CLASS = cn(
  '[--menu-room:var(--radix-context-menu-content-available-width)]',
  '[--menu-shift:clamp(0px,9.5rem_-_var(--menu-room),3rem)]',
  '[--menu-width:calc(var(--menu-room)_+_var(--menu-shift))]',
  'min-w-[min(11rem,var(--menu-width))] max-w-(--menu-width)',
  'max-h-(--radix-context-menu-content-available-height) overflow-y-auto scrollbar-sleek wrap-anywhere',
  shiftInward
)
