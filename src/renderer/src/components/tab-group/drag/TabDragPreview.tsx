import { resolveTabColorPresentation } from '#shared/workspace-layout/tab-color'
import { resolveTabDragLeadingIconSpec, TabLeadingIcon } from '../../tab-bar/strip/TabLeadingIcon'
import type { TabDragItemData } from './tab-drag-data'

// Fill DragOverlay’s source-sized wrapper so the portal ghost stays aligned with the cursor outside its strip.
export default function TabDragPreview({
  drag,
  nodeRef
}: {
  drag: TabDragItemData
  nodeRef: React.Ref<HTMLDivElement>
}): React.JSX.Element {
  const colorPresentation = resolveTabColorPresentation(drag.color)
  return (
    <div
      ref={nodeRef}
      data-testid="tab-drag-preview"
      className="pointer-events-none flex h-full w-full items-center rounded-md border border-floating-border bg-popover px-2 text-xs text-foreground shadow-floating"
    >
      <TabLeadingIcon spec={resolveTabDragLeadingIconSpec(drag)} isActive />
      <span className="truncate">{drag.label}</span>
      {colorPresentation ? (
        <span className="ml-1.5 size-2 shrink-0 rounded-full" style={colorPresentation.dotStyle} />
      ) : null}
    </div>
  )
}
