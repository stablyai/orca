import React, { useCallback, useRef, useState } from 'react'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { SidebarLoadingStatus } from '@/components/sidebar/SidebarLoadingStatus'
import { useTranslate } from '@/i18n/use-translate'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { useWorktreeNativeDrag } from '../drag/use-native-drag'
import { usePendingSidebarReveal } from '../navigation/use-pending-reveal'
import { useSidebarRevealHighlight } from '../navigation/use-reveal-highlight'
import type { WorktreeListVirtualizer } from './use-virtualizer'
import { EMPTY_PROJECT_GROUPS, type VirtualizedWorktreeViewportProps } from './viewport-props'
import { useWorktreeViewportKeyboardNavigation } from './use-keyboard-navigation'
import { useWorktreeSidebarScrollSuppression } from './use-scroll-suppression'

const Viewport = lazyWithPreload(
  () =>
    import('./VirtualizedWorktreeViewport').then((module) => ({
      default: module.VirtualizedWorktreeViewport
    })),
  { reloadKey: 'worktree-viewport' }
)

export const preloadWorktreeViewport = Viewport.preload

// Keep one live region and delay when discovery hands off to the lazy viewport.
export function useWorktreeLoadingStatus(visible: boolean, showEmptyState: boolean) {
  const completed = useAppStoreKey('startupWorktreeRefreshCompleted')
  const [loaded, setLoaded] = useState(Viewport.isLoaded)
  const viewportContentRef = useCallback((node: HTMLDivElement | null) => {
    if (node) {
      setLoaded(true)
    }
  }, [])
  const pending = (!completed && !isSecondaryAppWindow()) || (!showEmptyState && !loaded)
  const loadingStatus = visible && pending ? <SidebarLoadingStatus section="workspaces" /> : null
  return { loadingStatus, viewportContentRef }
}

const WORKTREE_SIDEBAR_SCROLL_STYLE: React.CSSProperties = {
  // TanStack Virtual owns scroll correction. Native overflow anchoring fights it and causes jumps.
  overflowAnchor: 'none'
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
  const selectedParent =
    props.focusedWorktree ??
    (props.selectedWorktrees.length === 1 ? props.selectedWorktrees[0] : null)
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
        data-selected-worktree-id={selectedParent?.id}
        data-selected-worktree-host-id={
          props.focusedWorkspaceExecutionHostId ?? selectedParent?.hostId
        }
        tabIndex={0}
        role="listbox"
        aria-busy={virtualizer === null || undefined}
        aria-label={t('auto.components.sidebar.WorktreeList.bfbedc547b', 'Worktrees')}
        aria-orientation="vertical"
        aria-multiselectable="true"
        {...keyboardNav.containerProps}
        onPointerDown={handleScrollPointerDown}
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
      </div>
    </div>
  )
})
