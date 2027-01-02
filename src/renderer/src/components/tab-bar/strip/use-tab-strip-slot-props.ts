import { cn } from '@/lib/class-names'
import { useTabDragActive } from '../../tab-group/drag/tab-drag-context'
import {
  TAB_CONTAINER_WIDTH_CLASSES,
  TAB_PINNED_ICON_ONLY_CONTAINER_CLASSES,
  TAB_RENAME_WIDTH_CLASSES
} from './tab-width-rules'

type TabStripSlotProps = {
  className: string
  'data-tab-strip-slot': string
  'data-active-tab-dock': '' | undefined
  'data-pinned-icon-only'?: 'true'
}

/** Dock the active slot at viewport edges except during drag, when overlapping rects would corrupt drop targets. */
export function useTabStripSlotProps(
  tabId: string,
  isActive: boolean,
  options?: { iconOnly?: boolean }
): TabStripSlotProps {
  const isTabDragActive = useTabDragActive()
  const docks = isActive && !isTabDragActive
  const iconOnly = options?.iconOnly === true
  return {
    // Docking styles live in main.css, scoped to an enabled strip scroller.
    className: cn(
      'flex h-full items-center',
      iconOnly
        ? TAB_PINNED_ICON_ONLY_CONTAINER_CLASSES
        : [TAB_CONTAINER_WIDTH_CLASSES, TAB_RENAME_WIDTH_CLASSES]
    ),
    'data-tab-strip-slot': tabId,
    'data-active-tab-dock': docks ? '' : undefined,
    ...(iconOnly ? { 'data-pinned-icon-only': 'true' as const } : {})
  }
}
