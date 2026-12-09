import type { CSSProperties } from 'react'
import { cn } from '@/lib/class-names'
import { useAppStore } from '@/store'
import { normalizeTabSizing, type TabSizing } from '../../../../../shared/settings/tab-sizing'
import { useTabDragActive } from '../../tab-group/drag/tab-drag-context'
import {
  getTabContainerWidthClasses,
  getTabContainerWidthStyle,
  overflowingTabsSitAtWindowSlot,
  TAB_RENAME_WIDTH_CLASSES
} from './tab-width-rules'

type TabStripSlotProps = {
  className: string
  style: CSSProperties
  'data-tab-strip-slot': string
  'data-active-tab-dock': '' | undefined
}

function useTabSizing(): TabSizing {
  const tabSizingMode = useAppStore((s) => s.settings?.tabSizing)
  const tabSizingMinWidth = useAppStore((s) => s.settings?.tabSizingMinWidth)
  const tabSizingMaxWidth = useAppStore((s) => s.settings?.tabSizingMaxWidth)
  return normalizeTabSizing({
    tabSizing: tabSizingMode,
    tabSizingMinWidth,
    tabSizingMaxWidth
  })
}

/** Whether the strip may leave tabs unmounted; WindowedTabStrip asks once per strip instead of once per tab. */
export function useStripWindowable(): boolean {
  return overflowingTabsSitAtWindowSlot(useTabSizing())
}

/** Dock the active slot at viewport edges except during drag, when overlapping rects would corrupt drop targets. */
export function useTabStripSlotProps(tabId: string, isActive: boolean): TabStripSlotProps {
  const isTabDragActive = useTabDragActive()
  const tabSizing = useTabSizing()
  const docks = isActive && !isTabDragActive
  return {
    // Docking styles live in main.css, scoped to an enabled strip scroller.
    className: cn(
      'flex h-full items-center',
      getTabContainerWidthClasses(tabSizing.mode),
      TAB_RENAME_WIDTH_CLASSES
    ),
    style: getTabContainerWidthStyle(tabSizing),
    'data-tab-strip-slot': tabId,
    'data-active-tab-dock': docks ? '' : undefined
  }
}
