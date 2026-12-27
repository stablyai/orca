import React from 'react'
import { SortableContext } from '@dnd-kit/sortable'
import { TabStripTooltipProvider } from './TabStripTooltipProvider'

/** A bot's Home in its own slot left of the strip: outside its scroll, so it never moves or scrolls away. */
export function PinnedHomeTabSlot({
  sortableIds,
  withStrip,
  children
}: {
  sortableIds: string[]
  /** Other tabs share the bar. */
  withStrip: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    // Its own context: the windowed strip leaves Home out, and Home still takes drops after it.
    <SortableContext items={sortableIds}>
      <div
        data-pinned-home-slot=""
        // Read by the pane header: with side tabs beside it, Home adds a second 40px floor its action budget must keep.
        data-pinned-home-with-strip={withStrip ? '' : undefined}
        // Why: The bot name and Home share a 200px basis (+ left inset) while the strip beside it shrinks and scrolls; narrower, its title truncates,
        // then its color dot and its title hide whole (never a clipped sliver), down to the usual 40px tab floor.
        // No overflow-hidden so the drop marker centered in the gap after Home is never clipped; sr-only keeps the full title accessible.
        // Thresholds measure the pill (the content box, excluding pl-tab-strip-inset): 54 = 38 avatar tab + 16 for one character and an ellipsis; 70 = 54 + 16 working/unread mark; 74 = 44 icon tab + 16 + 14 color dot.
        // Home never scrolls, so its pill can claim no-drag directly without leaking past the strip.
        className="@container/pinned-home group/tab-strip flex h-full min-h-0 min-w-10 shrink grow-0 basis-[calc(200px_+_var(--tab-strip-inset))] items-center pl-tab-strip-inset [&>[data-tab-strip-slot]]:w-full [&>[data-tab-strip-slot]]:max-w-none [&>[data-tab-strip-slot]]:min-w-0 [&_[data-tab-id]]:[-webkit-app-region:no-drag] @max-[54px]/pinned-home:[&_.tab-label]:sr-only @max-[70px]/pinned-home:[&:has([data-tab-activity-mark])_.tab-label]:sr-only @max-[74px]/pinned-home:[&_[data-tab-color-dot]]:hidden"
      >
        <TabStripTooltipProvider>{children}</TabStripTooltipProvider>
      </div>
    </SortableContext>
  )
}
