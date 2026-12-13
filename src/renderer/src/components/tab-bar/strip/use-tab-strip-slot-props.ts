import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import { useTabDragActive } from '../../tab-group/drag/tab-drag-context'
import { TAB_CONTAINER_WIDTH_CLASSES, TAB_RENAME_WIDTH_CLASSES } from './tab-width-rules'

type TabStripSlotProps = {
  className: string
  'data-tab-strip-slot': string
  'data-active-tab-dock'?: ''
}

// User-sized and resizing slots take their inline width beyond the default pill cap.
const SIZED_SLOT_CLASSES = 'flex-none max-w-none [&>*]:max-w-none'
const RESIZING_SLOT_CLASSES =
  'data-[tab-resizing]:flex-none data-[tab-resizing]:max-w-none data-[tab-resizing]:[&>*]:max-w-none'

/** Dock the active slot at viewport edges except during drag, when overlapping rects would corrupt drop targets. */
export function useTabStripSlotProps(
  tabId: string,
  isActive: boolean,
  resizable = true
): TabStripSlotProps {
  const isTabDragActive = useTabDragActive()
  // TabStripSlotResizeHandle writes a user-sized tab's width itself.
  const hasStoredWidth = useAppStore((s) => resizable && s.tabWidthsById?.[tabId] !== undefined)
  const docks = isActive && !isTabDragActive
  return {
    // Docking styles live in main.css, scoped to an enabled strip scroller.
    className: cn(
      'flex h-full items-center',
      TAB_CONTAINER_WIDTH_CLASSES,
      !hasStoredWidth && TAB_RENAME_WIDTH_CLASSES,
      resizable && 'relative',
      resizable && (hasStoredWidth ? SIZED_SLOT_CLASSES : RESIZING_SLOT_CLASSES)
    ),
    'data-tab-strip-slot': tabId,
    'data-active-tab-dock': docks ? '' : undefined
  }
}
