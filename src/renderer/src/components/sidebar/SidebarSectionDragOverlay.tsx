import { useCallback, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  pointerWithin,
  useDndContext,
  useSensor,
  useSensors,
  type Modifier
} from '@dnd-kit/core'
import { ArrowDownUp } from 'lucide-react'
import { appStoreActions } from '@/store/actions'
import type { SidebarSection } from '#shared/sidebar-section-order'
import { cloneSidebarDragSource } from '@/lib/dom/worktree-sidebar-pointer-drag-dom'

const HEADER_PREVIEW_Z_INDEX = 999

const SIDEBAR_SECTION_MOUSE_SENSOR_OPTIONS = { activationConstraint: { distance: 4 } }
const SIDEBAR_SECTION_TOUCH_SENSOR_OPTIONS = {
  activationConstraint: { delay: 200, tolerance: 6 }
}

/** Without touch, skip the library's blocking window listener: Chromium rebuilds layers for it while lists scroll. */
class SidebarSectionTouchSensor extends TouchSensor {
  static override setup(): () => void {
    return navigator.maxTouchPoints > 0 ? super.setup() : () => {}
  }
}

function useSidebarSectionDragSensors() {
  return useSensors(
    useSensor(MouseSensor, SIDEBAR_SECTION_MOUSE_SENSOR_OPTIONS),
    useSensor(SidebarSectionTouchSensor, SIDEBAR_SECTION_TOUCH_SENSOR_OPTIONS)
  )
}

const sidebarSectionDragModifiers: Modifier[] = [
  ({ draggingNodeRect, scrollableAncestorRects: [viewport], transform }) => ({
    ...transform,
    x: 0,
    // Keep the preview within the sidebar viewport when the pointer leaves it.
    y:
      draggingNodeRect && viewport
        ? Math.max(
            viewport.top - draggingNodeRect.top,
            Math.min(transform.y, viewport.bottom - draggingNodeRect.bottom)
          )
        : transform.y
  })
]

// The workspace header's id follows its grouping.
const sectionOfHeader = (id: string | number): SidebarSection =>
  id === 'bots' || id === 'threads' ? id : 'projects'

/** Dropping one section header on another swaps the two sections. */
export function SidebarSectionDragArea({
  sidebarStyle,
  children
}: {
  sidebarStyle?: CSSProperties
  children: ReactNode
}): React.JSX.Element {
  return (
    <DndContext
      sensors={useSidebarSectionDragSensors()}
      modifiers={sidebarSectionDragModifiers}
      collisionDetection={pointerWithin}
      onDragStart={({ activatorEvent }) => {
        // A focused terminal would keep the Escape that cancels the drag.
        if (activatorEvent instanceof MouseEvent && document.activeElement instanceof HTMLElement) {
          document.activeElement.blur()
        }
      }}
      onDragEnd={({ active, over }) => {
        if (over && active.id !== over.id) {
          appStoreActions.swapSidebarSections(sectionOfHeader(active.id), sectionOfHeader(over.id))
        }
      }}
    >
      {children}
      <SidebarSectionDragOverlay sidebarStyle={sidebarStyle} />
    </DndContext>
  )
}

function SidebarSectionDragOverlay({
  sidebarStyle
}: {
  sidebarStyle?: CSSProperties
}): React.JSX.Element {
  const { active, activeNode, over } = useDndContext()
  const swapTarget = active && over && active.id !== over.id ? over.rect : null
  const previewRef = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node || !activeNode) {
        return
      }
      const clone = cloneSidebarDragSource(activeNode, [
        'data-sidebar-section',
        'data-sidebar-section-header',
        'data-sidebar-section-fold',
        'data-sidebar-section-title',
        'data-contextual-tour-target'
      ])
      clone.classList.remove('mt-2', 'opacity-0', 'pointer-events-none')
      node.replaceChildren(clone)
    },
    [activeNode]
  )

  return createPortal(
    <>
      <DragOverlay
        className="pointer-events-none rounded-md bg-worktree-sidebar shadow-xs ring-1 ring-worktree-sidebar-border"
        style={sidebarStyle}
        dropAnimation={null}
        zIndex={HEADER_PREVIEW_Z_INDEX}
      >
        {activeNode ? <div ref={previewRef} aria-hidden="true" inert /> : null}
      </DragOverlay>
      {swapTarget ? (
        <span
          aria-hidden="true"
          className="pointer-events-none fixed grid size-5 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-worktree-sidebar text-worktree-sidebar-foreground ring-1 ring-worktree-sidebar-ring"
          style={{
            ...sidebarStyle,
            left: (swapTarget.left + swapTarget.right) / 2,
            top: swapTarget.top,
            zIndex: HEADER_PREVIEW_Z_INDEX + 1
          }}
        >
          <ArrowDownUp className="size-3" />
        </span>
      ) : null}
    </>,
    document.body
  )
}
