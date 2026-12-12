import React, { useRef } from 'react'
import { cn } from '@/lib/class-names'
import { AppRailEdgeLip } from './AppRailEdgeLip'
import { useAppRailAutoHide } from './use-app-rail-auto-hide'
import { AppRailHideHandle } from './AppRailHideHandle'

/** Rail layout: a left column (auto-hide capable) or a horizontal strip above the workspace list. */
export type AppRailOrientation = 'vertical' | 'horizontal'

/**
 * The rail's landmark, docked as a column or, with auto-hide on, floating over the content like the macOS Dock: it
 * waits off the left edge and slides back out on edge hover or keyboard focus.
 * Why one root in both modes: toggling auto-hide from the rail's own menu must not remount the toolbar and drop focus.
 */
export function AppRailFrame({
  autoHide,
  divider,
  label,
  style,
  orientation = 'vertical',
  children
}: {
  autoHide: boolean
  /** Docked only: separates the rail from a same-colored neighbor; the content card draws its own edge. */
  divider: boolean
  label: string
  style?: React.CSSProperties
  orientation?: AppRailOrientation
  children: React.ReactNode
}): React.JSX.Element {
  const navRef = useRef<HTMLElement | null>(null)
  // Auto-hide is a left-edge gesture; a horizontal band always shows its icons.
  const floating = autoHide && orientation === 'vertical'
  const { peeking, lipHandlers, navHandlers } = useAppRailAutoHide(floating, navRef)
  if (orientation === 'horizontal') {
    return (
      <div className="relative flex w-full min-h-0 shrink-0 flex-row">
        <nav
          ref={navRef}
          aria-label={label}
          className={cn(
            'relative flex w-full min-h-0 flex-row items-center bg-worktree-sidebar',
            divider && 'border-b border-worktree-sidebar-border'
          )}
          style={style}
          {...navHandlers}
        >
          {children}
        </nav>
      </div>
    )
  }
  return (
    <div
      data-app-rail-auto-hide={autoHide ? (peeking ? 'peeking' : 'hidden') : undefined}
      className={cn('relative flex min-h-0 flex-1 shrink-0 flex-col', autoHide ? 'w-0' : 'w-10')}
    >
      {autoHide ? <AppRailEdgeLip active={!peeking} handlers={lipHandlers} /> : null}
      <nav
        ref={navRef}
        aria-label={label}
        // A peeking rail can overlap a browser pane whose docked DevTools, a native view, would paint over it; this
        // makes the dock swap to a snapshot while they overlap. Off-screen when hidden, so it covers nothing then.
        // Not on the lip: it spans the full height while the rail is hidden and would snapshot DevTools all the time.
        data-paints-over-native-views={autoHide ? '' : undefined}
        className={cn(
          'group/rail flex flex-col bg-worktree-sidebar',
          autoHide
            ? // Inset from the edge, rounded and lifted; hidden, it waits off the left edge but stays in the tab order.
              // The ::before bridges the inset gap so a pointer resting on the window edge still counts as over the rail.
              cn(
                'absolute top-1.5 bottom-1.5 left-1.5 z-40 w-12 rounded-xl before:absolute before:-inset-y-1.5 before:-left-2 before:w-2 before:content-[""] border border-worktree-sidebar-border shadow-floating transition-transform duration-[420ms] ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none',
                peeking ? 'translate-x-0' : '-translate-x-[calc(100%+16px)]'
              )
            : cn(
                'relative min-h-0 w-10 flex-1 shrink-0',
                divider &&
                  'after:pointer-events-none after:absolute after:top-2.5 after:right-0 after:bottom-2.5 after:w-px after:bg-worktree-sidebar-border'
              )
        )}
        style={style}
        {...navHandlers}
      >
        {children}
        <AppRailHideHandle autoHide={autoHide} />
      </nav>
    </div>
  )
}
