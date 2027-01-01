import React, { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getNextSidebarResizeWidth, useSidebarResize } from '@/hooks/useSidebarResize'
import { useBotsListedOrPending } from '@/lib/bot-catalog'
import { readBotsListedOrPending } from '@/lib/bot-catalog-snapshot'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { BOTS_GROUP_KEY } from '#shared/sidebar-list/sections/group-keys'
import { SIDEBAR_BOTS_MIN_HEIGHT, SIDEBAR_THREADS_MIN_HEIGHT } from '#shared/sidebar-bots-height'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { isSecondarySidebarWindow } from '@/lib/workspace/ownership/window-ownership-client'
import {
  PROJECTS_KEPT_HEIGHT,
  botsSection,
  isSectionOpen,
  measureBotsMaxHeightBesideProjects,
  measureSidebarBotsMaxHeight,
  renderedHeight,
  sectionMinimum,
  siblingSection,
  threadsSection,
  visibleProjectsList
} from './sidebar-section-measurements'

// The hook's numeric size; 0 renders the class's default 40% cap.
const DEFAULT_CAP = 0
const SIZED_ATTRIBUTE = 'data-sidebar-section-sized'
const KEEPS_PROJECTS_ATTRIBUTE = 'data-sidebar-threads-keeps-projects'
const BOTS_KEEPS_PROJECTS_ATTRIBUTE = 'data-sidebar-bots-keeps-projects'

const SPLIT_SELECTOR = '[data-sidebar-bots-split]'
const SEARCH_HOLD_ATTRIBUTE = 'data-bots-search-hold'

function isThreads(section: HTMLElement): boolean {
  return section.hasAttribute('data-sidebar-threads-split')
}

/** An empty Bots section takes only its header, and the main window's height is only a maximum in a
 *  window that lists fewer bots. */
function botsMayBeExact(): boolean {
  return readBotsListedOrPending() && !isSecondarySidebarWindow()
}

function savedBotsHeightIsExact(): boolean {
  return useAppStore.getState().sidebarBotsHeightIsExact && botsMayBeExact()
}

/** Threads always takes its saved height. A Bots height may only be a maximum. */
function savedHeightIsExact(section: HTMLElement): boolean {
  return isThreads(section) || savedBotsHeightIsExact()
}

/** Whether the section takes the height the user is dragging it to, even with fewer rows. */
function resizedHeightIsExact(section: HTMLElement): boolean {
  return isThreads(section) || (visibleProjectsList(section) !== null && botsMayBeExact())
}

function measureResizeMaxHeight(section: HTMLElement): number {
  return !isThreads(section) && resizedHeightIsExact(section)
    ? measureBotsMaxHeightBesideProjects(section)
    : measureSidebarBotsMaxHeight(section)
}

/** Whether Bots keeps the height a resize ends with: only if the Projects list still has its rows.
 *  A Threads resize can't make a maximum exact. */
function endedBotsHeightIsExact(section: HTMLElement): boolean {
  const list = visibleProjectsList(section)
  const mayBeExact = isThreads(section) ? savedBotsHeightIsExact() : botsMayBeExact()
  return list !== null && mayBeExact && renderedHeight(list) >= PROJECTS_KEPT_HEIGHT
}

/** An exact size is taken even by a section with fewer rows; any other is only a maximum. */
function applyBotsCap(section: HTMLElement, size: number, exact: boolean): void {
  const height = size > DEFAULT_CAP ? `${size}px` : ''
  section.style.maxHeight = height
  section.toggleAttribute(SIZED_ATTRIBUTE, height !== '')
  section.style.flexBasis = exact ? height : ''
}

/** Threads sized with Projects out of view leaves its list three rows, until a resize with both in view. */
function syncKeepsProjects(section: HTMLElement): void {
  const threads = threadsSection(section)
  threads?.toggleAttribute(
    KEEPS_PROJECTS_ATTRIBUTE,
    isSectionOpen(threads) && useAppStore.getState().sidebarThreadsSizedWithoutProjects
  )
}

/** Bots taller than its rows leaves the Projects list three rows. */
function syncBotsKeepsProjects(section: HTMLElement): void {
  const bots = botsSection(section)
  bots?.toggleAttribute(
    BOTS_KEEPS_PROJECTS_ATTRIBUTE,
    isSectionOpen(bots) && bots.hasAttribute(SIZED_ATTRIBUTE) && savedHeightIsExact(bots)
  )
}

/** The other open section during a resize, and the height it is held to until the end. */
type HeldSibling = { section: HTMLElement; height: number }

/** A user resize in progress: what to put back if it ends with no visible change. */
type ResizeStart = { height: number; hold: string; sibling: HeldSibling | null }

function openSibling(section: HTMLElement): HTMLElement | null {
  const sibling = visibleProjectsList(section) && siblingSection(section)
  return sibling && isSectionOpen(sibling) ? sibling : null
}

function startUserResize(section: HTMLElement): ResizeStart {
  const sibling = openSibling(section)
  return {
    height: section.offsetHeight,
    hold: section.style.height,
    sibling: sibling && { section: sibling, height: renderedHeight(sibling) }
  }
}

/** Gives a section its own cap back; one that is folded or fills the sidebar has none. */
function applySavedCap(section: HTMLElement | undefined): void {
  if (!section) {
    return
  }
  const { sidebarBotsHeight, sidebarThreadsHeight } = useAppStore.getState()
  const saved = isThreads(section) ? sidebarThreadsHeight : sidebarBotsHeight
  applyBotsCap(
    section,
    (isSectionOpen(section) && saved) || DEFAULT_CAP,
    savedHeightIsExact(section)
  )
}

/** What a section would take if nothing squeezed it. */
function unsqueezedHeight(section: HTMLElement): number {
  section.style.flexShrink = '0'
  const height = renderedHeight(section)
  section.style.flexShrink = ''
  return height
}

/** A resize the user is making while search holds the height moves the hold with it. */
function applyUserResize(section: HTMLElement, size: number, { sibling }: ResizeStart): void {
  applyBotsCap(section, size, resizedHeightIsExact(section))
  // Until the resize ends only the neighbors give way: Projects first, then the other section.
  section.style.flexShrink = visibleProjectsList(section) ? '0' : ''
  threadsSection(section)?.removeAttribute(KEEPS_PROJECTS_ATTRIBUTE)
  botsSection(section)?.removeAttribute(BOTS_KEEPS_PROJECTS_ATTRIBUTE)
  if (sibling && openSibling(section) === sibling.section) {
    applyBotsCap(sibling.section, sibling.height, true)
  }
  if (size > DEFAULT_CAP && section.hasAttribute(SEARCH_HOLD_ATTRIBUTE)) {
    section.style.height = `${size}px`
  }
}

/** The size to keep if the window got shorter mid-drag: what fits with the other section usable. */
function fitUserResize(section: HTMLElement, size: number, start: ResizeStart): number {
  const viewport = section.parentElement
  if (!viewport || !visibleProjectsList(section)) {
    return size
  }
  // It may have opened, closed or been replaced since the start.
  const sibling = openSibling(section)
  let missing = 0
  if (sibling) {
    const shown = renderedHeight(sibling)
    const wanted =
      sibling === start.sibling?.section ? start.sibling.height : unsqueezedHeight(sibling)
    missing = Math.max(0, Math.min(wanted, sectionMinimum(sibling)) - shown)
  }
  const excess = missing + viewport.scrollHeight - viewport.clientHeight
  if (excess < 1) {
    return size
  }
  const fitted = Math.floor(renderedHeight(section) - excess)
  return Math.max(Math.min(start.height, sectionMinimum(section)), fitted)
}

/** Ends the holds. Returns the height to save for the other section if the resize squeezed it, or if
 *  it would now grow and move the split. */
function endUserResize(
  section: HTMLElement,
  moved: boolean,
  botsExact: boolean
): number | undefined {
  const sibling = openSibling(section)
  if (!sibling) {
    section.style.flexShrink = ''
    return undefined
  }
  const shown = renderedHeight(sibling)
  const squeezed = unsqueezedHeight(sibling) - shown >= 1
  section.style.flexShrink = ''
  applySavedCap(sibling)
  const growth = renderedHeight(sibling) - shown
  // Shrinking to its own saved height only gives space back, so that height stays.
  if (!moved || growth <= -1 || (growth < 1 && !squeezed)) {
    return undefined
  }
  // Rounding up would push the resized section back by a pixel.
  const height = Math.floor(shown)
  applyBotsCap(sibling, height, isThreads(sibling) || botsExact)
  return height
}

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

/** Holds the Projects list. It keeps about three rows until the user sizes a section with it in view,
 *  which may take them all. */
export function SidebarProjectsListSlot({
  botsShown,
  collapsed = false,
  covered = false,
  children
}: {
  botsShown: boolean
  /** Hidden, not unmounted, so the list keeps its scroll and open dialogs. */
  collapsed?: boolean
  /** The tour's example is drawn in the list's place. */
  covered?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div
      data-sidebar-projects-list=""
      className={cn(
        'flex min-h-0 flex-1 flex-col',
        covered && 'relative [&>:not([data-sidebar-view-example])]:invisible',
        botsShown &&
          '[[data-sidebar-content-viewport]:not(:has(>[data-sidebar-section-sized]))>&]:min-h-30',
        botsShown &&
          '[[data-sidebar-content-viewport]:has(>[data-sidebar-threads-keeps-projects])>&]:min-h-30',
        botsShown &&
          '[[data-sidebar-content-viewport]:has(>[data-sidebar-bots-keeps-projects])>&]:min-h-30',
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
      hideDivider={projectsHidden}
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
  section: 'bots' | 'threads'
  savedHeight: number | null
  collapsed: boolean
  hideDivider?: boolean
  projectsCollapsed?: boolean
  projectsFirst: boolean
  children: React.ReactNode
}) {
  const t = useTranslate()
  const threads = section === 'threads'
  const fillsSidebar = projectsCollapsed && !collapsed
  const cap = collapsed || fillsSidebar ? DEFAULT_CAP : (savedHeight ?? DEFAULT_CAP)
  const sizedWithoutProjects = useAppStoreKey('sidebarThreadsSizedWithoutProjects')
  const botsListed = useBotsListedOrPending()
  const botsHeightIsExact = useAppStoreKey('sidebarBotsHeightIsExact') && botsListed
  const resizeDirection = projectsFirst ? -1 : 1
  // Set from drag start until the drag ends: only then do applied sizes move the search hold.
  const dragRef = useRef<ResizeStart | null>(null)

  // Removed mid-drag: the other section must not stay held.
  useEffect(
    () => () => {
      const held = dragRef.current?.sibling?.section
      if (held) {
        applySavedCap(held)
        syncKeepsProjects(held)
        syncBotsKeepsProjects(held)
      }
    },
    []
  )

  // Stable without the React Compiler too: a new callback would drop the other section's hold on this one.
  const applyRenderedSize = useCallback(
    (section: HTMLElement, size: number): void =>
      dragRef.current
        ? applyUserResize(section, size, dragRef.current)
        : applyBotsCap(section, size, savedHeightIsExact(section)),
    []
  )

  const { containerRef, onResizeStart, isResizing } = useSidebarResize<HTMLDivElement>({
    axis: 'y',
    isOpen: true,
    width: cap,
    minWidth: threads ? SIDEBAR_THREADS_MIN_HEIGHT : SIDEBAR_BOTS_MIN_HEIGHT,
    maxWidth: Infinity,
    deltaSign: resizeDirection,
    // onResizeEnd saves every moved drag, with the height of a section it squeezed.
    setWidth: () => {},
    measureStartSize: (section) => {
      dragRef.current = startUserResize(section)
      return dragRef.current.height
    },
    measureMaxSize: measureResizeMaxHeight,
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
    if (!openSibling(resized)) {
      applySavedCap(start.sibling?.section)
    }
    const botsExact = endedBotsHeightIsExact(resized)
    if (moved && height !== null && !threads) {
      // Before the other section is measured: Bots back at its rows no longer squeezes it.
      applyBotsCap(resized, height, botsExact)
    }
    const siblingHeight = endUserResize(resized, moved, botsExact)
    if (!moved || height === null) {
      // Nothing moved, or the search floor hid it: put back the saved cap and the opening hold.
      applyBotsCap(resized, cap, savedHeightIsExact(resized))
      syncKeepsProjects(resized)
      syncBotsKeepsProjects(resized)
      if (searching) {
        resized.style.height = start.hold
      }
      return
    }
    if (searching) {
      resized.style.height = `${height}px`
    }
    // Folded Threads keeps the answer it has: this resize did not size it.
    const besideSibling = openSibling(resized) !== null
    const sizedThreads = threads || besideSibling
    appStoreActions.setSidebarSectionHeights({
      ...(threads
        ? { threads: height, bots: siblingHeight }
        : { bots: height, threads: siblingHeight }),
      // Threads dragged over the Projects rows ends an exact Bots height, or the rows would push it back.
      botsHeightIsExact:
        threads && siblingHeight === undefined && (botsExact || !besideSibling)
          ? undefined
          : botsExact,
      threadsSizedWithoutProjects: sizedThreads ? !visibleProjectsList(resized) : undefined
    })
    syncKeepsProjects(resized)
    if (collapsed || fillsSidebar) {
      // Folded, or left to fill the sidebar, mid-drag: the height is for later.
      applyBotsCap(resized, cap, savedHeightIsExact(resized))
    }
    syncBotsKeepsProjects(resized)
  }

  useLayoutEffect(() => {
    // Folding an unsized section leaves its cap at 0, so the hook would not clear another drag's hold.
    if (containerRef.current && !dragRef.current) {
      applyBotsCap(containerRef.current, cap, savedHeightIsExact(containerRef.current))
      if (threads) {
        syncKeepsProjects(containerRef.current)
      } else {
        syncBotsKeepsProjects(containerRef.current)
      }
    }
  }, [cap, collapsed, fillsSidebar, threads, sizedWithoutProjects, botsHeightIsExact, containerRef])

  const startResize = useCallback(
    (event: React.MouseEvent) => {
      // The drag overlay covers the handle after the first press, so onDoubleClick never fires.
      if (event.detail >= 2) {
        event.preventDefault()
        appStoreActions.setSidebarSectionHeights(
          section === 'threads'
            ? { threads: null, threadsSizedWithoutProjects: false }
            : { bots: null, botsHeightIsExact: false }
        )
        return
      }
      onResizeStart(event)
    },
    [onResizeStart, section]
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
        threads && !collapsed && 'min-h-34',
        threads && projectsFirst && 'mt-auto',
        !hideDivider && (projectsFirst ? 'scroll-mt-1 border-t' : 'scroll-mb-1 border-b'),
        !threads && 'has-[>:where([role=status]:not(:empty))]:min-h-22',
        // `:where` lets the search floors below win.
        '[&:where([data-sidebar-bots-keeps-projects])]:min-h-22',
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
            const start = startUserResize(section)
            const nextHeight = getNextSidebarResizeWidth({
              clientX: event.key === 'ArrowDown' ? 8 : -8,
              startX: 0,
              startWidth: start.height,
              deltaSign: resizeDirection,
              minWidth: sectionMinimum(section),
              maxWidth: measureResizeMaxHeight(section)
            })
            if (nextHeight === start.height) {
              return
            }
            applyUserResize(section, nextHeight, start)
            finishResize(nextHeight, start)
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
