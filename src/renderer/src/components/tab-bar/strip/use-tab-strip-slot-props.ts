import { cn } from '@/lib/class-names'
import { useTabDragActive } from '../../tab-group/drag/tab-drag-context'
import {
  TERMINAL_TAB_CONTAINER_WIDTH_CLASSES,
  CONTENT_TAB_CONTAINER_WIDTH_CLASSES
} from './tab-width-rules'

type TabStripSlotProps = {
  className: string
  'data-tab-strip-slot': string
  'data-active-tab-dock': '' | undefined
}

/** Dock the active slot at viewport edges except during drag, when overlapping rects would corrupt drop targets. */
export function useTabStripSlotProps(
  tabId: string,
  isActive: boolean,
  sizing: 'content' | 'terminal' = 'content'
): TabStripSlotProps {
  const isTabDragActive = useTabDragActive()
  const docks = isActive && !isTabDragActive
  return {
    className: cn(
      'flex h-full items-center',
      sizing === 'terminal'
        ? TERMINAL_TAB_CONTAINER_WIDTH_CLASSES
        : CONTENT_TAB_CONTAINER_WIDTH_CLASSES,
      // Reserve a stable editing width without measuring or storing layout in React.
      'has-[[data-tab-rename-input]]:w-[300px] has-[[data-tab-rename-input]]:flex-none',
      // Paint the strip's own surface behind the sticky dock so translucent pills never bleed scrolling tabs through.
      docks &&
        'sticky inset-x-0 z-10 bg-tab-bar [[data-unfocused-split-group]_&]:bg-strip-bg-unfocused-group'
    ),
    'data-tab-strip-slot': tabId,
    'data-active-tab-dock': docks ? '' : undefined
  }
}
