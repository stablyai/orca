import { cn } from '@/lib/class-names'
import { useTabDragActive } from '../../tab-group/drag/tab-drag-context'
import { useTabShortcutDigit } from './use-tab-shortcut-digit'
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
  const showsShortcutDigit = useTabShortcutDigit(tabId) !== undefined
  return {
    // Docking styles live in main.css, scoped to an enabled strip scroller.
    className: cn(
      'flex h-full items-center',
      TAB_CONTAINER_WIDTH_CLASSES,
      TAB_RENAME_WIDTH_CLASSES,
      // Positions the digit badge; main.css's sticky dock outranks it on the docked slot.
      showsShortcutDigit && 'relative'
    ),
    'data-tab-strip-slot': tabId,
    'data-active-tab-dock': docks ? '' : undefined
  }
}
