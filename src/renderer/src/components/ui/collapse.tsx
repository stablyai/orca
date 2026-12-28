'use client'

import * as React from 'react'
import { useLayoutEffect, useRef, useState } from 'react'
import { cn } from '@/lib/class-names'
import { Collapsible, CollapsibleContent } from './collapsible'

function canAnimateCollapseElement(el: HTMLElement | null): boolean {
  if (!el || typeof window === 'undefined' || typeof getComputedStyle !== 'function') {
    return false
  }
  if (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return false
  }
  return getComputedStyle(el).display === 'grid'
}

// Only a committed open panel can have a CSS exit transition to wait for.
function useGridExit(open: boolean) {
  const rootRef = useRef<HTMLDivElement>(null)
  const [phase, setPhase] = useState<'initial' | 'visible' | 'hidden'>(open ? 'initial' : 'hidden')
  const closing = !open && phase !== 'hidden'
  useLayoutEffect(() => {
    if (open && phase === 'hidden') {
      setPhase('visible')
    } else if (closing) {
      if (!canAnimateCollapseElement(rootRef.current)) {
        setPhase('hidden')
        return
      }
      const timer = window.setTimeout(() => setPhase('hidden'), 210)
      return () => window.clearTimeout(timer)
    }
    return undefined
  }, [open, closing, phase])
  return {
    rootRef,
    closing,
    animated: phase !== 'initial' || !open,
    finish: () => setPhase('hidden')
  }
}

type CollapseProps = {
  open: boolean
  /** Keep children mounted in the DOM when closed (for search jumps, draft preservation, or aria-controls lookups). */
  keepMounted?: boolean
  id?: string
  role?: React.AriaRole
  className?: string
  /** Lay out the clipping wrapper as a flex column so scrollable flex-1 children stretch inside `keepMounted` mode. */
  flexColumn?: boolean
  /** Allow overflow outside the clipping box while open (for nested popovers/editors that cannot clip). */
  overflowVisibleWhenOpen?: boolean
  /** Preserve focus-ring room around inner controls when open (6px clip margin). */
  allowFocusRingOverflow?: boolean
  children: React.ReactNode
}

/**
 * Animated vertical collapse for state-driven disclosures.
 * Default mode unmounts children after the close animation via Radix Collapsible Presence;
 * `keepMounted` keeps children in the DOM with `hidden` + `inert` once settled closed and
 * animates smoothly via CSS grid-rows transitions.
 */
function Collapse({
  open,
  keepMounted = false,
  id,
  role,
  className,
  flexColumn = false,
  overflowVisibleWhenOpen = false,
  allowFocusRingOverflow = true,
  children
}: CollapseProps): React.JSX.Element {
  const { rootRef, animated, closing, finish } = useGridExit(keepMounted && open)
  if (keepMounted) {
    const settledHidden = !open && !closing
    return (
      <div
        ref={rootRef}
        id={id}
        role={role}
        data-slot="collapse"
        data-state={open ? 'open' : 'closed'}
        data-animated={animated ? 'true' : undefined}
        hidden={settledHidden}
        aria-hidden={!open}
        inert={!open}
        onTransitionEnd={(event) => {
          if (
            closing &&
            event.target === event.currentTarget &&
            event.propertyName === 'grid-template-rows'
          ) {
            finish()
          }
        }}
        className={cn('orca-collapse-mounted', className)}
      >
        <div
          className={cn(
            'min-h-0 min-w-0',
            open && overflowVisibleWhenOpen ? 'overflow-visible' : 'overflow-clip',
            open &&
              !overflowVisibleWhenOpen &&
              allowFocusRingOverflow &&
              '[overflow-clip-margin:6px]',
            flexColumn && 'flex flex-col'
          )}
        >
          {children}
        </div>
      </div>
    )
  }

  return (
    <Collapsible open={open} className={className}>
      <CollapsibleContent id={id} role={role} animation="height" inert={!open}>
        {children}
      </CollapsibleContent>
    </Collapsible>
  )
}

type HorizontalCollapseProps = {
  open: boolean
  keepMounted?: boolean
  id?: string
  className?: string
  innerClassName?: string
  children: React.ReactNode
}

/**
 * Animated horizontal collapse for sidebars, diff file trees, TOCs, and side rails.
 * Unmounts children after the 180ms close transition unless `keepMounted` is set.
 */
function HorizontalCollapse({
  open,
  keepMounted = false,
  id,
  className,
  innerClassName,
  children
}: HorizontalCollapseProps): React.JSX.Element | null {
  const { rootRef, animated, closing, finish } = useGridExit(open)
  if (!keepMounted && !open && !closing) {
    return null
  }

  const settledHidden = !open && !closing
  return (
    <div
      ref={rootRef}
      id={id}
      data-slot="horizontal-collapse"
      data-state={open ? 'open' : 'closed'}
      data-animated={animated ? 'true' : undefined}
      hidden={settledHidden}
      aria-hidden={!open}
      inert={!open}
      onTransitionEnd={(event) => {
        if (
          closing &&
          event.target === event.currentTarget &&
          event.propertyName === 'grid-template-columns'
        ) {
          finish()
        }
      }}
      className={cn('orca-collapse-x shrink-0', className)}
    >
      <div className={cn('min-w-0 min-h-0 overflow-hidden', innerClassName)}>{children}</div>
    </div>
  )
}

type ExitContentProps = { content: React.ReactNode }

// Radix owns the lifetime. Derivation schedules no updates, even for freshly allocated children.
class ExitContent extends React.Component<ExitContentProps, ExitContentProps> {
  state = { content: this.props.content }

  static getDerivedStateFromProps({ content }: ExitContentProps): ExitContentProps | null {
    return content === null ? null : { content }
  }

  render(): React.ReactNode {
    return this.state.content
  }
}

function CollapsePresence<T>({
  value,
  children,
  ...props
}: Omit<CollapseProps, 'open' | 'keepMounted' | 'children'> & {
  value: T | null
  children: (value: T) => React.ReactNode
}): React.JSX.Element {
  return (
    <Collapse {...props} open={value !== null}>
      <ExitContent content={value === null ? null : children(value)} />
    </Collapse>
  )
}

export { Collapse, CollapsePresence, HorizontalCollapse }
