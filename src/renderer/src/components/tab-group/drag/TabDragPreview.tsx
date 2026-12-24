import { resolveTabDragLeadingIconSpec, TabLeadingIcon } from '../../tab-bar/strip/TabLeadingIcon'
import { TabColorDot } from '@/components/tab-bar/TabColorDot'
import type { TabDragItemData } from './tab-drag-data'

// Fill DragOverlay’s source-sized wrapper so the portal ghost stays aligned with the cursor outside its strip.
export default function TabDragPreview({
  drag,
  nodeRef
}: {
  drag: TabDragItemData
  nodeRef: React.Ref<HTMLDivElement>
}): React.JSX.Element {
  return (
    <div
      ref={nodeRef}
      data-testid="tab-drag-preview"
      className="pointer-events-none flex h-full w-full items-center rounded-md border border-floating-border bg-popover px-2 text-xs text-foreground shadow-floating"
    >
      <TabLeadingIcon spec={resolveTabDragLeadingIconSpec(drag)} isActive />
      <span className="truncate">{drag.label}</span>
      <TabColorDot color={drag.color} className="ml-1.5" />
    </div>
  )
}
