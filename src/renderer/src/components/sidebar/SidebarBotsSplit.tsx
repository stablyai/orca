import React, { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getNextSidebarResizeWidth, useSidebarResize } from '@/hooks/useSidebarResize'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  BOTS_GROUP_KEY,
  BOT_GROUPS_GROUP_KEY
} from '../../../../shared/sidebar-list/sections/group-keys'
import {
  SIDEBAR_BOTS_MIN_HEIGHT,
  SIDEBAR_THREADS_MIN_HEIGHT
} from '../../../../shared/sidebar-bots-height'
import { appStoreActions } from '@/store/actions'
import {
  DEFAULT_CAP,
  SEARCH_HOLD_ATTRIBUTE,
  applyBotsCap,
  applySavedCap,
  applyUserResize,
  endUserResize,
  fitUserResize,
  heightKeyOf,
  holdSidebarBotsHeightForSearch,
  measureSidebarBotsMaxHeight,
  openSiblings,
  sectionMinimum,
  startUserResize,
  type ResizableSidebarSection,
  type ResizeStart
} from './sidebar-section-split-layout'

export { holdSidebarBotsHeightForSearch, measureSidebarBotsMaxHeight, type ResizableSidebarSection }

/** Holds the Projects list. It keeps about three rows until the user sizes a section, which may take them all. */
export function SidebarProjectsListSlot({
  botsShown,
  collapsed = false,
  children
}: {
  botsShown: boolean
  /** Hidden, not unmounted, so the list keeps its scroll and open dialogs. */
  collapsed?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      data-sidebar-projects-list=""
      className={cn(
        'flex min-h-0 flex-1 flex-col',
        botsShown &&
          '[[data-sidebar-content-viewport]:not(:has(>[data-sidebar-section-sized]))>&]:min-h-30',
        collapsed && 'hidden'
      )}
    >
      {children}
    </div>
  )
}

/** Wraps the Bots section so the seam between sections drags to split the sidebar height.
 * Flex shrink (not a measured budget) absorbs fixed-row and window changes. */
export function SidebarBotsSplit({
  projectsCollapsed = false,
  projectsHidden = false,
  standalone = false,
  projectsFirst = false,
  children
}: {
  /** Folded Projects leaves Bots the whole height, with no seam to drag. */
  projectsCollapsed?: boolean
  projectsHidden?: boolean
  standalone?: boolean
  projectsFirst?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const savedHeight = useAppStoreKey('sidebarBotsHeight')
  const collapsed = useAppStoreKey(
    'collapsedGroups',
    (groups) => groups.has(BOTS_GROUP_KEY) && !standalone
  )
  return (
    <SidebarSectionSplit
      section="bots"
      savedHeight={savedHeight}
      hideDivider={projectsHidden && standalone}
      collapsed={collapsed}
      projectsCollapsed={projectsCollapsed}
      projectsFirst={projectsFirst}
    >
      {children}
    </SidebarSectionSplit>
  )
}

/** Wraps the Bot Groups section with its own drag-to-resize split and persisted height cap. */
export function SidebarBotGroupsSplit({
  projectsCollapsed = false,
  projectsHidden = false,
  standalone = false,
  projectsFirst = false,
  children
}: {
  projectsCollapsed?: boolean
  projectsHidden?: boolean
  standalone?: boolean
  projectsFirst?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const savedHeight = useAppStoreKey('sidebarBotGroupsHeight')
  const collapsed = useAppStoreKey(
    'collapsedGroups',
    (groups) => groups.has(BOT_GROUPS_GROUP_KEY) && !standalone
  )
  return (
    <SidebarSectionSplit
      section="bot-groups"
      savedHeight={savedHeight}
      hideDivider={projectsHidden && standalone}
      collapsed={collapsed}
      projectsCollapsed={projectsCollapsed}
      projectsFirst={projectsFirst}
    >
      {children}
    </SidebarSectionSplit>
  )
}

export function SidebarSectionSplit({
  section,
  savedHeight,
  collapsed,
  hideDivider = false,
  projectsCollapsed = false,
  projectsFirst,
  children
}: {
  section: ResizableSidebarSection
  savedHeight: number | null
  collapsed: boolean
  hideDivider?: boolean
  projectsCollapsed?: boolean
  projectsFirst: boolean
  children: React.ReactNode
}) {
  const t = useTranslate()
  const threads = section === 'threads'
  const botGroups = section === 'bot-groups'
  const fillsSidebar = projectsCollapsed && !collapsed
  const cap = collapsed || fillsSidebar ? DEFAULT_CAP : (savedHeight ?? DEFAULT_CAP)
  const resizeDirection = projectsFirst ? -1 : 1
  // Set from drag start until the drag ends: only then do applied sizes move the search hold.
  const dragRef = useRef<ResizeStart | null>(null)

  // Removed mid-drag: sibling sections must not stay held.
  useEffect(
    () => () => {
      for (const item of dragRef.current?.siblings ?? []) {
        applySavedCap(item.section)
      }
    },
    []
  )

  // Stable without the React Compiler too: a new callback would drop sibling holds on this one.
  const applyRenderedSize = useCallback(
    (target: HTMLElement, size: number): void =>
      dragRef.current ? applyUserResize(target, size, dragRef.current) : applyBotsCap(target, size),
    []
  )

  const { containerRef, onResizeStart, isResizing } = useSidebarResize<HTMLDivElement>({
    axis: 'y',
    isOpen: true,
    width: cap,
    minWidth: threads ? SIDEBAR_THREADS_MIN_HEIGHT : SIDEBAR_BOTS_MIN_HEIGHT,
    maxWidth: Infinity,
    deltaSign: resizeDirection,
    // onResizeEnd saves every moved drag, with the height of any section it squeezed.
    setWidth: () => {},
    measureStartSize: (target) => {
      dragRef.current = startUserResize(target)
      return dragRef.current.height
    },
    measureMaxSize: measureSidebarBotsMaxHeight,
    applyRenderedSize,
    onResizeEnd: (movedTo) => {
      const start = dragRef.current
      dragRef.current = null
      if (start) {
        finishResize(movedTo, start)
      }
    }
  })

  function finishResize(movedTo: number | null, start: ResizeStart): void {
    const resized = containerRef.current
    if (!resized) {
      return
    }
    const searching = resized.hasAttribute(SEARCH_HOLD_ATTRIBUTE)
    // The search floor can render taller than asked; hold what shows, and save it.
    let height = movedTo
    if (movedTo !== null) {
      height = fitUserResize(resized, movedTo, start)
      if (height !== movedTo) {
        applyUserResize(resized, height, start)
      }
      height = searching ? resized.offsetHeight : height
    }
    const moved = movedTo !== null && !(searching && height === start.height)
    const liveOpen = new Set(openSiblings(resized))
    for (const item of start.siblings) {
      if (!liveOpen.has(item.section)) {
        applySavedCap(item.section)
      }
    }
    const siblingUpdates = endUserResize(resized, moved)
    if (!moved || height === null) {
      // Nothing moved, or the search floor hid it: put back the saved cap and the opening hold.
      applyBotsCap(resized, cap)
      if (searching) {
        resized.style.height = start.hold
      }
      return
    }
    if (searching) {
      resized.style.height = `${height}px`
    }
    appStoreActions.setSidebarSectionHeights({
      ...siblingUpdates,
      [heightKeyOf(section)]: height
    })
    if (collapsed || fillsSidebar) {
      // Folded, or left to fill the sidebar, mid-drag: the height is for later.
      applyBotsCap(resized, cap)
    }
  }

  useLayoutEffect(() => {
    // Folding an unsized section leaves its cap at 0, so the hook would not clear another drag's hold.
    if (containerRef.current && !dragRef.current) {
      applyBotsCap(containerRef.current, cap)
    }
  }, [cap, collapsed, fillsSidebar, containerRef])

  const startResize = useCallback(
    (event: React.MouseEvent) => {
      // The drag overlay covers the handle after the first press, so onDoubleClick never fires.
      if (event.detail >= 2) {
        event.preventDefault()
        appStoreActions.setSidebarSectionHeights({ [heightKeyOf(section)]: null })
        return
      }
      onResizeStart(event)
    },
    [onResizeStart, section]
  )

  return (
    <div
      ref={containerRef}
      data-sidebar-bots-split={section === 'bots' ? '' : undefined}
      data-sidebar-bot-groups-split={botGroups ? '' : undefined}
      data-sidebar-threads-split={threads ? '' : undefined}
      className={cn(
        'relative flex min-h-12 flex-col border-worktree-sidebar-section-divider pb-2',
        threads && !collapsed && 'min-h-28',
        threads && projectsFirst && 'mt-auto',
        !hideDivider && (projectsFirst ? 'scroll-mt-1 border-t' : 'scroll-mb-1 border-b'),
        'has-[>:where([role=status]:not(:empty))]:min-h-22',
        'has-[[data-bot-sidebar-search=single-row]]:min-h-34 has-[[data-bot-sidebar-search=multiple-rows]]:min-h-47',
        fillsSidebar ? 'flex-1' : threads || botGroups ? 'max-h-[35%]' : 'max-h-[40%]'
      )}
    >
      {children}
      {collapsed || projectsCollapsed ? null : (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="horizontal"
          aria-valuenow={savedHeight ?? SIDEBAR_BOTS_MIN_HEIGHT}
          aria-label={
            threads
              ? t('sidebar.threadsSplit.resize', 'Resize threads')
              : botGroups
                ? t('sidebar.botGroupsSplit.resize', 'Resize bot groups and projects')
                : t('sidebar.botsSplit.resize', 'Resize bots and projects')
          }
          data-sidebar-bots-resize-handle={section === 'bots' ? '' : undefined}
          data-sidebar-bot-groups-resize-handle={botGroups ? '' : undefined}
          data-sidebar-threads-resize-handle={threads ? '' : undefined}
          className={cn(
            'group absolute inset-x-0 z-10 h-2 scroll-my-0.5 cursor-row-resize outline-none focus-visible:bg-ring/10',
            projectsFirst ? '-top-1' : '-bottom-1',
            isResizing && 'bg-ring/10'
          )}
          onMouseDown={startResize}
          onFocus={(event) => {
            event.currentTarget.setAttribute(
              'aria-valuenow',
              String(containerRef.current?.offsetHeight)
            )
            event.currentTarget.scrollIntoView({ block: 'nearest', behavior: 'instant' })
          }}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') {
              return
            }
            event.preventDefault()
            const target = containerRef.current
            if (!target) {
              return
            }
            const start = startUserResize(target)
            const nextHeight = getNextSidebarResizeWidth({
              clientX: event.key === 'ArrowDown' ? 8 : -8,
              startX: 0,
              startWidth: start.height,
              deltaSign: resizeDirection,
              minWidth: sectionMinimum(target),
              maxWidth: measureSidebarBotsMaxHeight(target)
            })
            if (nextHeight === start.height) {
              return
            }
            applyUserResize(target, nextHeight, start)
            finishResize(nextHeight, start)
            event.currentTarget.setAttribute('aria-valuenow', String(target.offsetHeight))
            event.currentTarget.scrollIntoView({ block: 'nearest', behavior: 'instant' })
          }}
        >
          {/* Recolor the divider on hover. The handle sits 3px past the border from the padding box. */}
          <div
            className={cn(
              'absolute inset-x-0 h-px bg-transparent transition-colors group-hover:bg-worktree-sidebar-ring group-active:bg-worktree-sidebar-ring group-focus-visible:bg-worktree-sidebar-ring',
              projectsFirst ? 'top-0.75' : 'bottom-0.75'
            )}
          />
        </div>
      )}
    </div>
  )
}
