import React, { useCallback, useLayoutEffect, useState } from 'react'
import { useAppStore } from '@/store'
import { useSidebarResize } from '@/hooks/useSidebarResize'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  measureSidebarBotsMaxHeight,
  sidebarProjectsListBeside
} from '@/components/sidebar/SidebarBotsSplit'
import { SIDEBAR_BOTS_MIN_HEIGHT } from '../../../../shared/sidebar-bots-height'

// The hook's numeric size; 0 renders the class's default 30% cap.
const DEFAULT_CAP = 0
const KEYBOARD_STEP = 8

function applyOfficeCap(section: HTMLElement, size: number): void {
  section.style.maxHeight = size > DEFAULT_CAP ? `${size}px` : ''
}

/**
 * The Office section's own block, sized like Bots: the divider on its Projects side drags to
 * split the sidebar's height with the Projects list, and a double-click puts the default back.
 */
export function SidebarOfficeSplit({
  projectsBelow,
  collapsed,
  children
}: {
  /** The divider and its handle sit on the edge that faces Projects. */
  projectsBelow: boolean
  collapsed: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const savedHeight = useAppStore((s) => s.sidebarOfficeHeight)
  const setSidebarOfficeHeight = useAppStore((s) => s.setSidebarOfficeHeight)
  const resizeDirection = projectsBelow ? 1 : -1

  const { containerRef, onResizeStart, isResizing } = useSidebarResize<HTMLDivElement>({
    axis: 'y',
    isOpen: true,
    width: savedHeight ?? DEFAULT_CAP,
    minWidth: SIDEBAR_BOTS_MIN_HEIGHT,
    maxWidth: Infinity,
    deltaSign: resizeDirection,
    setWidth: setSidebarOfficeHeight,
    measureStartSize: (section) => section.offsetHeight,
    measureMaxSize: measureSidebarBotsMaxHeight,
    applyRenderedSize: applyOfficeCap
  })

  // The saved height is only a cap, so the separator reports the height the section renders at,
  // in pixels between the resize limits. Short content can render below the drag minimum.
  const [size, setSize] = useState<{ now: number; min: number; max: number } | null>(null)
  useLayoutEffect(() => {
    const section = containerRef.current
    if (!section) {
      return undefined
    }
    const measure = (): void => {
      const now = Math.round(section.offsetHeight)
      setSize({
        now,
        min: Math.min(SIDEBAR_BOTS_MIN_HEIGHT, now),
        max: Math.max(Math.round(measureSidebarBotsMaxHeight(section)), now)
      })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(section)
    // The maximum follows the sidebar's height and the Projects list's, which changes alone when
    // Bots resizes, so both are watched.
    const parent = section.parentElement
    if (parent) {
      observer.observe(parent)
    }
    const projectsList = sidebarProjectsListBeside(section)
    if (projectsList) {
      observer.observe(projectsList)
    }
    return () => observer.disconnect()
  }, [containerRef])

  const startResize = useCallback(
    (event: React.MouseEvent) => {
      // The drag overlay covers the handle after the first press, so onDoubleClick never fires.
      if (event.detail >= 2) {
        event.preventDefault()
        setSidebarOfficeHeight(null)
        return
      }
      onResizeStart(event)
    },
    [onResizeStart, setSidebarOfficeHeight]
  )

  return (
    <div
      ref={containerRef}
      data-sidebar-office-section=""
      className={cn(
        'relative flex min-h-12 shrink-0 flex-col border-worktree-sidebar-section-divider pb-2',
        projectsBelow ? 'scroll-mb-1 border-b' : 'scroll-mt-1 border-t',
        'max-h-[30%]'
      )}
    >
      {children}
      {collapsed ? null : (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="horizontal"
          aria-valuenow={size?.now ?? SIDEBAR_BOTS_MIN_HEIGHT}
          aria-valuemin={size?.min ?? SIDEBAR_BOTS_MIN_HEIGHT}
          aria-valuemax={size?.max ?? SIDEBAR_BOTS_MIN_HEIGHT}
          aria-label={t('office.section.resize', 'Resize office and projects')}
          data-sidebar-office-resize-handle=""
          className={cn(
            'group absolute inset-x-0 z-10 h-2 cursor-row-resize outline-none focus-visible:bg-ring/10',
            projectsBelow ? '-bottom-1' : '-top-1',
            isResizing && 'bg-ring/10'
          )}
          onMouseDown={startResize}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') {
              return
            }
            event.preventDefault()
            const section = containerRef.current
            if (!section) {
              return
            }
            const step =
              (event.key === 'ArrowDown' ? KEYBOARD_STEP : -KEYBOARD_STEP) * resizeDirection
            const nextHeight = Math.max(
              SIDEBAR_BOTS_MIN_HEIGHT,
              Math.min(measureSidebarBotsMaxHeight(section), section.offsetHeight + step)
            )
            applyOfficeCap(section, nextHeight)
            setSidebarOfficeHeight(nextHeight)
          }}
        >
          <div
            className={cn(
              'absolute inset-x-0 h-px bg-transparent transition-colors group-hover:bg-worktree-sidebar-ring group-active:bg-worktree-sidebar-ring group-focus-visible:bg-worktree-sidebar-ring',
              projectsBelow ? 'bottom-0.75' : 'top-0.75'
            )}
          />
        </div>
      )}
    </div>
  )
}
