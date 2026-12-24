import { useContext, type CSSProperties } from 'react'
import { cn } from '@/lib/class-names'
import { useTabDragActive } from '../../tab-group/drag/tab-drag-context'
import { TabFolderStripColor } from '../folders/tab-folder-strip-color'
import { TAB_CONTAINER_WIDTH_CLASSES, TAB_RENAME_WIDTH_CLASSES } from './tab-width-rules'

type TabStripSlotProps = {
  className: string
  'data-tab-strip-slot': string
  'data-active-tab-dock': '' | undefined
  style: CSSProperties | undefined
}

/** Dock the active slot at viewport edges except during drag, when overlapping rects would corrupt drop targets. */
export function useTabStripSlotProps(tabId: string, isActive: boolean): TabStripSlotProps {
  const isTabDragActive = useTabDragActive()
  const folderColor = useContext(TabFolderStripColor)
  const docks = isActive && !isTabDragActive
  return {
    // Docking styles live in main.css, scoped to an enabled strip scroller.
    className: cn(
      'flex h-full items-center',
      TAB_CONTAINER_WIDTH_CLASSES,
      TAB_RENAME_WIDTH_CLASSES
    ),
    'data-tab-strip-slot': tabId,
    'data-active-tab-dock': docks ? '' : undefined,
    style: folderColor
      ? {
          backgroundImage: `linear-gradient(${folderColor}, ${folderColor})`,
          backgroundSize: '100% 2px',
          backgroundPosition: 'bottom',
          backgroundRepeat: 'no-repeat'
        }
      : undefined
  }
}
