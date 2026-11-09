import type { CSSProperties } from 'react'
import type { TabSizing, TabSizingMode } from '../../../../../shared/settings/tab-sizing'

// Shared overflow floor; keep min-w-[88px] below and tab-strip-window.ts stride in sync.
export const TAB_PILL_MIN_WIDTH_PX = 88

// Widths come from settings through these vars, so each class string stays static for Tailwind.
const MIN = 'min-w-[var(--tab-min-width)]'
const MAX = 'max-w-[var(--tab-max-width)]'
const CHILD_MAX = '[&>*]:max-w-[var(--tab-max-width)]'

// Size pills to their content (capped at the max width by the child cap) with the min width as a floor. Why grow from a zero basis:
// equal shares capped at content shrink the widest tabs first, so short titles keep their width while long ones truncate.
// Slot children must not set container-type: inline-size; its containment zeroes the max-content that max-w-max reads.
const AUTO_CONTAINER_WIDTH_CLASSES = `flex-1 max-w-max ${MIN} ${CHILD_MAX}`

const CONTAINER_WIDTH_CLASSES: Record<Exclude<TabSizingMode, 'auto'>, string> = {
  // Always as wide as the title; the strip scrolls instead of squeezing tabs.
  fit: `w-max ${MIN} flex-none`,
  // Start at the title width and shrink toward the min width when space runs out.
  shrink: `w-max ${MIN} flex-initial`,
  // The strip is content-sized, so equal widths start at the max and shrink evenly to the min.
  fixed: `w-[var(--tab-max-width)] ${MAX} ${MIN} flex-auto ${CHILD_MAX}`
}

export function getTabContainerWidthClasses(mode: TabSizingMode): string {
  return mode === 'auto' ? AUTO_CONTAINER_WIDTH_CLASSES : CONTAINER_WIDTH_CLASSES[mode]
}

type TabWidthVars = CSSProperties & Record<'--tab-min-width' | '--tab-max-width', string>

export function getTabContainerWidthStyle(tabSizing: TabSizing): TabWidthVars {
  return {
    '--tab-min-width': `${tabSizing.minWidth}px`,
    '--tab-max-width': `${tabSizing.maxWidth}px`
  }
}

// Reserve a stable editing width during inline rename without measuring or storing layout in React.
export const TAB_RENAME_WIDTH_CLASSES =
  'has-[[data-tab-rename-input]]:w-[var(--tab-max-width)] has-[[data-tab-rename-input]]:max-w-[var(--tab-max-width)] has-[[data-tab-rename-input]]:flex-none'

export const TAB_LABEL_WIDTH_CLASSES = 'tab-label min-w-0 flex-1 truncate'
