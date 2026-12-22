import React, { useCallback, useRef } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useSidebarResize } from '@/hooks/useSidebarResize'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { BOTS_GROUP_KEY } from '../../../../shared/sidebar-list/sections/group-keys'
import {
  SIDEBAR_BOTS_MIN_HEIGHT,
  computeSidebarBotsMaxHeight,
  computeSidebarSiblingHeight
} from '../../../../shared/sidebar-bots-height'
import { appStoreActions } from '@/store/actions'

// The hook's numeric size; 0 renders the class's default 40% cap.
const DEFAULT_CAP = 0
const PROJECTS_LIST_SELECTOR = ':scope > [data-sidebar-projects-list]'
const BOTS_SPLIT_SELECTOR = ':scope > [data-sidebar-bots-split]'
const THREADS_SPLIT_SELECTOR = ':scope > [data-sidebar-threads-split]'

function sectionMinimum(section: HTMLElement): number {
  return Math.max(
    SIDEBAR_BOTS_MIN_HEIGHT,
    Number.parseFloat(getComputedStyle(section).minHeight) || 0
  )
}

/** The visible Projects list and the other resizable section beside a dragged one. */
function readNeighbors(
  section: HTMLElement
): { list: HTMLElement; sibling: HTMLElement | null } | null {
  const parent = section.parentElement
  const list = parent?.querySelector<HTMLElement>(PROJECTS_LIST_SELECTOR)
  if (!parent || !list || list.classList.contains('hidden')) {
    return null
  }
  const threads = section.hasAttribute('data-sidebar-threads-split')
  const sibling = parent.querySelector<HTMLElement>(
    threads ? BOTS_SPLIT_SELECTOR : THREADS_SPLIT_SELECTOR
  )
  return { list, sibling }
}

/** Threads fills its height; Bots is content-sized, so it grows only as far as its rows scroll. */
function readGrowRoom(section: HTMLElement): number {
  if (section.hasAttribute('data-sidebar-threads-split')) {
    return Infinity
  }
  let room = 0
  for (const list of section.querySelectorAll<HTMLElement>('[data-bot-sidebar-list]')) {
    room += Math.max(0, list.scrollHeight - list.clientHeight)
  }
  return room
}

/** A drag's hold on the other section, which gives up height once the Projects list is gone. */
type SiblingShare = {
  sibling: HTMLElement
  setHeight: (height: number | null) => void
  sectionStart: number
  listStart: number
  siblingStart: number
  siblingMin: number
  growRoom: number
  maxHeight: string
  flexBasis: string
  height: number | null
}

function startSiblingShare(section: HTMLElement): SiblingShare | null {
  const neighbors = readNeighbors(section)
  const sibling = neighbors?.sibling
  if (!neighbors || !sibling) {
    return null
  }
  return {
    sibling,
    setHeight: sibling.hasAttribute('data-sidebar-threads-split')
      ? appStoreActions.setSidebarThreadsHeight
      : appStoreActions.setSidebarBotsHeight,
    sectionStart: section.offsetHeight,
    listStart: neighbors.list.offsetHeight,
    siblingStart: sibling.offsetHeight,
    siblingMin: sectionMinimum(sibling),
    growRoom: readGrowRoom(section),
    maxHeight: sibling.style.maxHeight,
    flexBasis: sibling.style.flexBasis,
    height: null
  }
}

function restoreSibling(share: SiblingShare): void {
  share.height = null
  share.sibling.style.maxHeight = share.maxHeight
  share.sibling.style.flexBasis = share.flexBasis
}

function applySiblingShare(share: SiblingShare | null, size: number): void {
  if (!share) {
    return
  }
  const height = computeSidebarSiblingHeight({ size, ...share })
  if (height === null) {
    restoreSibling(share)
    return
  }
  share.height = height
  applyBotsCap(share.sibling, height)
}

function commitSiblingShare(share: SiblingShare | null): void {
  if (share?.height != null) {
    share.setHeight(share.height)
  }
}

/** Tallest the Bots section may be dragged right now, from the Projects list's live height. */
export function measureSidebarBotsMaxHeight(section: HTMLElement): number {
  const neighbors = readNeighbors(section)
  if (neighbors) {
    const { sibling } = neighbors
    const spare = sibling ? sibling.offsetHeight - sectionMinimum(sibling) : 0
    return computeSidebarBotsMaxHeight(section.offsetHeight, neighbors.list.offsetHeight, spare)
  }
  const list = section.parentElement?.querySelector<HTMLElement>(PROJECTS_LIST_SELECTOR)
  if (list && section.hasAttribute('data-sidebar-threads-split')) {
    const bots = section.parentElement?.querySelector<HTMLElement>(BOTS_SPLIT_SELECTOR)
    const minimum = bots ? sectionMinimum(bots) : 0
    const siblings = Array.from(section.parentElement?.children ?? [])
    const bottom = Math.max(...siblings.map((sibling) => sibling.getBoundingClientRect().bottom))
    // Spare height sits in the auto margin above Threads, or below the last section.
    const free =
      (Number.parseFloat(getComputedStyle(section).marginTop) || 0) +
      Math.max(0, (section.parentElement?.getBoundingClientRect().bottom ?? bottom) - bottom)
    return Math.max(
      SIDEBAR_BOTS_MIN_HEIGHT,
      section.offsetHeight + free + Math.max(0, (bots?.offsetHeight ?? 0) - minimum)
    )
  }
  return computeSidebarBotsMaxHeight(section.offsetHeight, Infinity)
}

const SPLIT_SELECTOR = '[data-sidebar-bots-split]'
const SEARCH_HOLD_ATTRIBUTE = 'data-bots-search-hold'

function applyBotsCap(section: HTMLElement, size: number): void {
  const height = size > DEFAULT_CAP ? `${size}px` : ''
  section.style.maxHeight = height
  if (section.hasAttribute('data-sidebar-threads-split')) {
    section.style.flexBasis = height
  }
}

/** A resize the user is making while search holds the height moves the hold with it. */
function applyUserResize(section: HTMLElement, size: number): void {
  applyBotsCap(section, size)
  if (size > DEFAULT_CAP && section.hasAttribute(SEARCH_HOLD_ATTRIBUTE)) {
    section.style.height = `${size}px`
  }
}

/** A user resize in progress: what to put back if it ends with no visible change. */
type ResizeStart = { height: number; hold: string; share: SiblingShare | null }

/** Holds the Bots section at the height search opened with, so neither the field's results nor an
 *  empty state resizes it or moves Projects. Returns the release, which hands height back to content.
 *  One layout read per open; nothing runs per keystroke. */
export function holdSidebarBotsHeightForSearch(inside: Element): () => void {
  const section = inside.closest<HTMLElement>(SPLIT_SELECTOR)
  if (!section) {
    return () => {}
  }
  section.style.height = `${section.offsetHeight}px`
  section.setAttribute(SEARCH_HOLD_ATTRIBUTE, '')
  return () => {
    section.removeAttribute(SEARCH_HOLD_ATTRIBUTE)
    section.style.height = ''
  }
}

/** Holds the Projects list; a dragged section may shrink it down to just the Projects header. */
export function SidebarProjectsListSlot({
  collapsed = false,
  children
}: {
  /** Hidden, not unmounted, so the list keeps its scroll and open dialogs. */
  collapsed?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      data-sidebar-projects-list=""
      className={cn('flex min-h-0 flex-1 flex-col', collapsed && 'hidden')}
    >
      {children}
    </div>
  )
}

/** Wraps the Bots section so the seam between sections drags to split the sidebar height.
 * Flex shrink (not a measured budget) absorbs fixed-row and window changes. */
export function SidebarBotsSplit({
  projectsCollapsed = false,
  projectsFirst = false,
  children
}: {
  /** Folded Projects leaves Bots the whole height, with no seam to drag. */
  projectsCollapsed?: boolean
  projectsFirst?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const savedHeight = useAppStoreKey('sidebarBotsHeight')
  const collapsed = useAppStoreKey('collapsedGroups', (groups) => groups.has(BOTS_GROUP_KEY))
  return (
    <SidebarSectionSplit
      section="bots"
      savedHeight={savedHeight}
      setHeight={appStoreActions.setSidebarBotsHeight}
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
  setHeight,
  collapsed,
  projectsCollapsed = false,
  projectsFirst,
  children
}: {
  section: 'bots' | 'threads'
  savedHeight: number | null
  setHeight: (height: number | null) => void
  collapsed: boolean
  projectsCollapsed?: boolean
  projectsFirst: boolean
  children: React.ReactNode
}) {
  const t = useTranslate()
  const threads = section === 'threads'
  const fillsSidebar = projectsCollapsed && !collapsed
  const resizeDirection = projectsFirst ? -1 : 1
  // Set from drag start until the drag ends: only then do applied sizes move the search hold.
  const dragRef = useRef<ResizeStart | null>(null)

  const { containerRef, onResizeStart, isResizing } = useSidebarResize<HTMLDivElement>({
    axis: 'y',
    isOpen: true,
    width: collapsed || fillsSidebar ? DEFAULT_CAP : (savedHeight ?? DEFAULT_CAP),
    minWidth: SIDEBAR_BOTS_MIN_HEIGHT,
    maxWidth: Infinity,
    deltaSign: resizeDirection,
    // While search holds the height, onResizeEnd settles every drag, including one ending at the saved cap.
    setWidth: (nextHeight) => {
      if (!containerRef.current?.hasAttribute(SEARCH_HOLD_ATTRIBUTE)) {
        setHeight(nextHeight)
      }
    },
    measureStartSize: (section) => {
      dragRef.current = {
        height: section.offsetHeight,
        hold: section.style.height,
        share: startSiblingShare(section)
      }
      return dragRef.current.height
    },
    measureMaxSize: measureSidebarBotsMaxHeight,
    applyRenderedSize: (section, size) => {
      if (!dragRef.current) {
        applyBotsCap(section, size)
        return
      }
      applyUserResize(section, size)
      applySiblingShare(dragRef.current.share, size)
    },
    onResizeEnd: (movedTo) => {
      const start = dragRef.current
      dragRef.current = null
      if (start?.share) {
        if (movedTo === null) {
          restoreSibling(start.share)
        } else {
          commitSiblingShare(start.share)
        }
      }
      const section = containerRef.current
      if (!start || !section?.hasAttribute(SEARCH_HOLD_ATTRIBUTE)) {
        return
      }
      if (movedTo === null) {
        // Back where it started: the hook put the saved cap back; put the opening hold back too.
        section.style.height = start.hold
        return
      }
      persistResize(movedTo, start)
    }
  })

  function persistResize(nextHeight: number, start: ResizeStart): void {
    const section = containerRef.current
    if (!section?.hasAttribute(SEARCH_HOLD_ATTRIBUTE)) {
      setHeight(nextHeight)
      return
    }
    const renderedHeight = section.offsetHeight
    if (renderedHeight === start.height) {
      // A search-floor-masked resize must not change the cap restored when search closes, nor the hold.
      applyBotsCap(section, savedHeight ?? DEFAULT_CAP)
      section.style.height = start.hold
      return
    }
    // The floor can render taller than asked; hold what shows, and save it.
    section.style.height = `${renderedHeight}px`
    setHeight(renderedHeight)
  }

  const startResize = useCallback(
    (event: React.MouseEvent) => {
      // The drag overlay covers the handle after the first press, so onDoubleClick never fires.
      if (event.detail >= 2) {
        event.preventDefault()
        setHeight(null)
        return
      }
      onResizeStart(event)
    },
    [onResizeStart, setHeight]
  )

  return (
    // min-h-12 keeps the Bots header and its gap when a short sidebar shrinks the section.
    // While Bots search is open the section keeps room for the field and one or two rows,
    // and holds the height it opened with (holdSidebarBotsHeightForSearch).
    // The border is the Bots/Projects divider, drawn whether or not the seam can be dragged.
    <div
      ref={containerRef}
      data-sidebar-bots-split={threads ? undefined : ''}
      data-sidebar-threads-split={threads ? '' : undefined}
      className={cn(
        'relative flex min-h-12 flex-col border-worktree-sidebar-section-divider pb-2',
        threads && !collapsed && 'min-h-28',
        threads && projectsFirst && 'mt-auto',
        projectsFirst ? 'scroll-mt-1 border-t' : 'scroll-mb-1 border-b',
        'has-[>:where([role=status]:not(:empty))]:min-h-22',
        'has-[[data-bot-sidebar-search=single-row]]:min-h-34 has-[[data-bot-sidebar-search=multiple-rows]]:min-h-47',
        fillsSidebar ? 'flex-1' : threads ? 'max-h-[35%]' : 'max-h-[40%]'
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
              : t('sidebar.botsSplit.resize', 'Resize bots and projects')
          }
          data-sidebar-bots-resize-handle={threads ? undefined : ''}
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
            const section = containerRef.current
            if (!section) {
              return
            }
            const height = section.offsetHeight
            const minimum = sectionMinimum(section)
            const nextHeight = Math.max(
              minimum,
              Math.min(
                measureSidebarBotsMaxHeight(section),
                height + (event.key === 'ArrowDown' ? 8 : -8) * resizeDirection
              )
            )
            const start = { height, hold: section.style.height, share: startSiblingShare(section) }
            applyUserResize(section, nextHeight)
            applySiblingShare(start.share, nextHeight)
            commitSiblingShare(start.share)
            persistResize(nextHeight, start)
            event.currentTarget.setAttribute('aria-valuenow', String(section.offsetHeight))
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
