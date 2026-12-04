import { cn } from '@/lib/class-names'
import { useTabDragActive } from '../../tab-group/drag/tab-drag-context'
import { TAB_CONTAINER_WIDTH_CLASSES, TAB_RENAME_WIDTH_CLASSES } from './tab-width-rules'

type TabStripSlotProps = {
  className: string
  'data-tab-strip-slot': string
  'data-active-tab-dock': '' | undefined
}

/** Dock the active slot at viewport edges except during drag, when overlapping rects would corrupt drop targets. */
export function useTabStripSlotProps(tabId: string, isActive: boolean): TabStripSlotProps {
  const isTabDragActive = useTabDragActive()
  const docks = isActive && !isTabDragActive
  return {
    className: cn(
      'flex h-full items-center',
      TAB_CONTAINER_WIDTH_CLASSES,
      TAB_RENAME_WIDTH_CLASSES,
      // Paint the strip's own surface behind the sticky dock so translucent pills never bleed scrolling tabs through.
      // Sticky stops at the strip padding, so a negative inset docks flush to the scroll edge; gap-wide
      // wings cover the gaps beside it so no scrolling tab slivers out from behind the dock.
      docks &&
        "sticky -inset-x-tab-strip-inset z-10 bg-tab-bar [[data-unfocused-split-group]_&]:bg-strip-bg-unfocused-group before:absolute before:inset-y-0 before:right-full before:w-tab-strip-gap before:bg-inherit before:content-[''] after:absolute after:inset-y-0 after:left-full after:w-tab-strip-gap after:bg-inherit after:content-['']"
    ),
    'data-tab-strip-slot': tabId,
    'data-active-tab-dock': docks ? '' : undefined
  }
}
