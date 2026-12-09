import { cn } from '@/lib/class-names'
import { useTabDragActive } from '../../tab-group/drag/tab-drag-context'
import { TAB_CONTAINER_WIDTH_CLASSES, TAB_RENAME_WIDTH_CLASSES } from './tab-width-rules'
import { TAB_STRIP_ORIENTATION, useTabStripOrientation } from './tab-strip-orientation'

type TabStripSlotProps = {
  className: string
  'data-tab-strip-slot': string
  'data-active-tab-dock': '' | undefined
}

/** Dock the active slot at viewport edges except during drag, when overlapping rects would corrupt drop targets. */
export function useTabStripSlotProps(tabId: string, isActive: boolean): TabStripSlotProps {
  const isTabDragActive = useTabDragActive()
  const orientation = useTabStripOrientation()
  if (orientation === TAB_STRIP_ORIENTATION.vertical) {
    // A vertical list scrolls itself and has no dock, so every slot fills the panel's width.
    return {
      className: 'flex w-full shrink-0 items-center',
      'data-tab-strip-slot': tabId,
      'data-active-tab-dock': undefined
    }
  }
  const docks = isActive && !isTabDragActive
  return {
    // Docking styles live in main.css, scoped to an enabled strip scroller.
    className: cn(
      'flex h-full items-center',
      TAB_CONTAINER_WIDTH_CLASSES,
      TAB_RENAME_WIDTH_CLASSES
    ),
    'data-tab-strip-slot': tabId,
    'data-active-tab-dock': docks ? '' : undefined
  }
}
