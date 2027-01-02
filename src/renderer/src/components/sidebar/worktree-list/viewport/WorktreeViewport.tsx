import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import React, { useCallback, useLayoutEffect, useReducer, useRef, useState } from 'react'
import HiddenProjectsSection from '../../hidden-projects/HiddenProjectsSection'
import { useTranslate } from '@/i18n/use-translate'
import type { useWorktreeNativeDrag } from '../drag/use-native-drag'
import { WorktreeViewportChunk as Viewport } from '../listing/worktree-list-chunks'
import { usePendingSidebarReveal } from '../navigation/use-pending-reveal'
import { useSidebarRevealHighlight } from '../navigation/use-reveal-highlight'
import type { WorktreeListVirtualizer } from './use-virtualizer'
import { EMPTY_PROJECT_GROUPS, type VirtualizedWorktreeViewportProps } from './viewport-props'
import { useWorktreeViewportKeyboardNavigation } from './use-keyboard-navigation'
import { useWorktreeSidebarScrollSuppression } from './use-scroll-suppression'

// Reports while rows wait on the lazy viewport; the list's gate owns the one live region.
export function useWorktreeViewportPending(
  showEmptyState: boolean,
  onPendingChange: (pending: boolean | null, empty?: boolean) => void
): React.RefCallback<HTMLDivElement> | null {
  const [loaded, viewportContentRef] = useReducer(
    (ready: boolean, node: HTMLDivElement | null) => ready || node !== null,
    undefined,
    Viewport.isLoaded
  )
  useLayoutEffect(() => {
    onPendingChange(!showEmptyState && !loaded, showEmptyState)
    return () => onPendingChange(null)
  }, [onPendingChange, showEmptyState, loaded])
  return loaded ? null : viewportContentRef
}

const WORKTREE_SIDEBAR_SCROLL_STYLE: React.CSSProperties = {
  // TanStack Virtual owns scroll correction. Native overflow anchoring fights it and causes jumps.
  overflowAnchor: 'none'
}

function openTerminalBelowWorktrees(event: React.MouseEvent<HTMLDivElement>): void {
  const root = event.currentTarget
  if (
    event.target !== root ||
    event.defaultPrevented ||
    event.button !== 0 ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  ) {
    return
  }
  // The scroll root also owns the narrow gutter beside every virtual row.
  const content = root.querySelector('[data-worktree-sidebar-content]')
  if (!content || event.clientY < content.getBoundingClientRect().bottom) {
    return
  }
  const state = useAppStore.getState()
  const id = state.activeWorktreeId
  if (!id || state.activeModal !== 'none' || hasVisibleOverlay()) {
    return
  }
  const groupId = state.activeGroupIdByWorktree[id] ?? state.groupsByWorktree[id]?.[0]?.id
  void appStoreActions.openNewTerminalTabInActiveWorkspace(groupId)
}

// The shortcut and its focus target must mount together, even while the cards load.
export const WorktreeViewport = React.memo(function WorktreeViewport({
  viewportContentRef,
  ...props
}: VirtualizedWorktreeViewportProps & {
  visible: boolean
  viewportContentRef: React.Ref<HTMLDivElement>
}) {
  const t = useTranslate()
  const scrollRef = useRef<HTMLDivElement>(null)
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  const setScrollRootRef = useCallback((node: HTMLDivElement | null) => {
    scrollRef.current = node
    setScrollElement(node)
  }, [])
  const nativeDragRef = useRef<ReturnType<typeof useWorktreeNativeDrag>>(null)
  const scrollSuppression = useWorktreeSidebarScrollSuppression(scrollRef)
  const { markDirectScrollInput } = scrollSuppression
  const keyboardNav = useWorktreeViewportKeyboardNavigation({
    props,
    scrollRef,
    markDirectScrollInput
  })
  // A reveal can unfold Projects before the virtualizer loads. Only scrolling needs the cards.
  const [virtualizer, setVirtualizer] = useState<WorktreeListVirtualizer['virtualizer'] | null>(
    null
  )
  const reveal = useSidebarRevealHighlight()
  usePendingSidebarReveal({
    ...props,
    ...reveal,
    renderRows: props.rows,
    virtualizer: props.visible ? virtualizer : null,
    scrollRef,
    projectGroups: props.visibleProjectGroups ?? props.projectGroups ?? EMPTY_PROJECT_GROUPS,
    markRevealScroll: scrollSuppression.markRevealScroll
  })
  const handleScrollPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const scrollbarWidth = event.currentTarget.offsetWidth - event.currentTarget.clientWidth
      if (scrollbarWidth <= 0) {
        return
      }
      const rect = event.currentTarget.getBoundingClientRect()
      if (event.clientX >= rect.right - scrollbarWidth) {
        markDirectScrollInput()
      }
    },
    [markDirectScrollInput]
  )

  return (
    <div
      data-worktree-sidebar-container
      data-contextual-tour-target="workspace-list"
      className="relative min-h-0 flex-1"
    >
      <div
        ref={setScrollRootRef}
        data-worktree-sidebar
        tabIndex={0}
        role="listbox"
        aria-busy={virtualizer === null || undefined}
        aria-label={t('auto.components.sidebar.WorktreeList.bfbedc547b', 'Worktrees')}
        aria-orientation="vertical"
        aria-multiselectable="true"
        {...keyboardNav.containerProps}
        onPointerDown={handleScrollPointerDown}
        onDoubleClick={openTerminalBelowWorktrees}
        onTouchMove={markDirectScrollInput}
        onWheel={markDirectScrollInput}
        onDragOver={(event) => nativeDragRef.current?.handleWorktreeDragOver(event)}
        onDrop={(event) => nativeDragRef.current?.handleWorktreeDrop(event)}
        className="worktree-sidebar-scrollbar h-full overflow-y-auto overflow-x-hidden pl-1 outline-none not-data-[pointer-focus]:focus-visible:ring-1 not-data-[pointer-focus]:focus-visible:ring-ring not-data-[pointer-focus]:focus-visible:ring-inset pt-px"
        style={WORKTREE_SIDEBAR_SCROLL_STYLE}
      >
        {scrollElement && (props.visible || Viewport.isLoaded()) && (
          <Viewport.WithFallback
            recoveryEnabled={props.visible}
            fallback={null}
            viewport={props}
            contentRef={viewportContentRef}
            scrollRef={scrollRef}
            scrollElement={scrollElement}
            scrollSuppression={scrollSuppression}
            keyboardPreview={keyboardNav.keyboardPreview}
            nativeDragRef={nativeDragRef}
            virtualizerRef={setVirtualizer}
            reveal={reveal}
          />
        )}
        <HiddenProjectsSection />
      </div>
    </div>
  )
})
