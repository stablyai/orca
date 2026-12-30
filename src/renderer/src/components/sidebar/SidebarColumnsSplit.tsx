import React, { useEffect, useRef } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  DEFAULT_SIDEBAR_BOTS_COLUMN_SHARE,
  SIDEBAR_BOTS_COLUMN_MIN_WIDTH,
  SIDEBAR_PROJECTS_COLUMN_MIN_WIDTH,
  clampSidebarBotsColumnShare
} from '#shared/sidebar-bots-column'
import { SidebarContentViewport } from './SidebarContentViewport'
import './sidebar-columns.css'

const KEYBOARD_STEP = 0.02

export type SidebarColumns = {
  /** Search and Bots; null while both columns do not apply, when `main` holds every section. */
  bots: React.ReactNode | null
  /** Projects and Threads. Stays mounted while the Bots column comes and goes. */
  main: React.ReactNode
  /** Projects is ordered before Bots, so the Bots column sits on the right. */
  botsOnRight: boolean
}

const basisOf = (share: number): string => `${(share * 100).toFixed(2)}%`

/** The sidebar's scrolling body: one column of `children`, or Bots beside the other sections. */
export function SidebarColumnsSplit({
  columns,
  children
}: {
  /** Null with the Bots column turned off: the sidebar is drawn as it always was. */
  columns: SidebarColumns | null
  children: React.ReactNode
}): React.JSX.Element {
  return columns ? (
    <SidebarColumnPair {...columns} />
  ) : (
    <SidebarContentViewport>{children}</SidebarContentViewport>
  )
}

/** Lays the Bots column beside Projects and Threads, with a divider that drags their width share. */
function SidebarColumnPair({ bots, main, botsOnRight }: SidebarColumns): React.JSX.Element {
  const t = useTranslate()
  const share = useAppStoreKey('sidebarBotsColumnShare') ?? DEFAULT_SIDEBAR_BOTS_COLUMN_SHARE
  const containerRef = useRef<HTMLDivElement>(null)
  const botsRef = useRef<HTMLDivElement>(null)
  // Set from press to release; the live share stays out of React so list renders cannot reset it.
  const draftRef = useRef<number | null>(null)
  const hasBots = bots !== null
  // The divider leaves with the Bots column, so a drag in progress can no longer end on it.
  useEffect(() => {
    if (!hasBots) {
      draftRef.current = null
    }
  }, [hasBots])

  const shareAt = (clientX: number): number | null => {
    const rect = containerRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0) {
      return null
    }
    const fromLeft = (clientX - rect.left) / rect.width
    return clampSidebarBotsColumnShare(botsOnRight ? 1 - fromLeft : fromLeft, rect.width)
  }

  return (
    <div
      ref={containerRef}
      data-sidebar-columns=""
      className={cn('flex min-h-0 min-w-0 flex-1', botsOnRight && 'flex-row-reverse')}
    >
      {bots === null ? null : (
        <div
          ref={botsRef}
          data-sidebar-column="bots"
          className="flex min-h-0 shrink flex-col"
          style={{ flexBasis: basisOf(share), minWidth: SIDEBAR_BOTS_COLUMN_MIN_WIDTH }}
        >
          <SidebarContentViewport>{bots}</SidebarContentViewport>
        </div>
      )}
      {bots === null ? null : (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-valuenow={Math.round(share * 100)}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={t('sidebar.columnsSplit.resize', 'Resize the Bots column')}
          data-sidebar-columns-resize-handle=""
          className="group relative z-10 w-px shrink-0 bg-worktree-sidebar-section-divider outline-none hover:bg-worktree-sidebar-ring focus-visible:bg-worktree-sidebar-ring active:bg-worktree-sidebar-ring"
          onPointerDown={(event) => {
            if (event.button !== 0) {
              return
            }
            event.preventDefault()
            event.currentTarget.setPointerCapture(event.pointerId)
            draftRef.current = share
          }}
          // Pointer events carry no click count, so the default share comes back on the click pair.
          onDoubleClick={() => appStoreActions.setSidebarColumnsSize({ botsShare: null })}
          onPointerMove={(event) => {
            if (draftRef.current === null || !botsRef.current) {
              return
            }
            const next = shareAt(event.clientX)
            if (next !== null) {
              draftRef.current = next
              botsRef.current.style.flexBasis = basisOf(next)
            }
          }}
          onPointerUp={(event) => {
            const draft = draftRef.current
            draftRef.current = null
            if (event.currentTarget.hasPointerCapture(event.pointerId)) {
              event.currentTarget.releasePointerCapture(event.pointerId)
            }
            if (draft !== null && draft !== share) {
              appStoreActions.setSidebarColumnsSize({ botsShare: draft })
            }
          }}
          onPointerCancel={() => {
            draftRef.current = null
            if (botsRef.current) {
              botsRef.current.style.flexBasis = basisOf(share)
            }
          }}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
              return
            }
            event.preventDefault()
            const width = containerRef.current?.getBoundingClientRect().width
            if (width) {
              const grow = (event.key === 'ArrowRight') !== botsOnRight
              appStoreActions.setSidebarColumnsSize({
                botsShare: clampSidebarBotsColumnShare(
                  share + (grow ? KEYBOARD_STEP : -KEYBOARD_STEP),
                  width
                )
              })
            }
          }}
        >
          {/* Wider than the drawn line so the divider is easy to grab. */}
          <div className="absolute inset-y-0 -inset-x-1 cursor-col-resize" />
        </div>
      )}
      <div
        data-sidebar-column="main"
        className="flex min-h-0 min-w-0 flex-1 flex-col"
        style={bots === null ? undefined : { minWidth: SIDEBAR_PROJECTS_COLUMN_MIN_WIDTH }}
      >
        <SidebarContentViewport>{main}</SidebarContentViewport>
      </div>
    </div>
  )
}
