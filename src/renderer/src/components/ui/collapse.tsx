'use client'

import * as React from 'react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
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
  /** Keep passing new children while closing, for content that must react to the close itself. */
  liveExit?: boolean
  children: React.ReactNode
}

type ExitContentProps = { active: boolean; content: React.ReactNode }

// Holds the last active content while Radix plays the exit. Schedules no updates, so fresh values cannot loop.
class ExitContent extends React.Component<ExitContentProps, { content: React.ReactNode }> {
  state = { content: this.props.content }

  static getDerivedStateFromProps({
    active,
    content
  }: ExitContentProps): { content: React.ReactNode } | null {
    return active ? { content } : null
  }

  render(): React.ReactNode {
    return this.state.content
  }
}

/**
 * Animated vertical collapse for state-driven disclosures.
 * Default mode holds the last open children while closing, so content may go null with `open`,
 * then unmounts them after the animation via Radix Collapsible Presence;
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
  liveExit = false,
  children
}: CollapseProps): React.JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null)
  const [prevOpen, setPrevOpen] = useState(open)
  const [animated, setAnimated] = useState(false)
  const [closing, setClosing] = useState(false)

  if (open !== prevOpen) {
    const wasOpen = prevOpen
    setPrevOpen(open)
    if (!animated) {
      setAnimated(true)
    }
    if (keepMounted) {
      if (wasOpen && !open) {
        setClosing(true)
      } else if (open && closing) {
        setClosing(false)
      }
    }
  }

  useLayoutEffect(() => {
    if (keepMounted && closing && !canAnimateCollapseElement(rootRef.current)) {
      setClosing(false)
    }
  }, [keepMounted, closing])

  useEffect(() => {
    if (!keepMounted || !closing) {
      return
    }
    const timer = window.setTimeout(() => setClosing(false), 210)
    return () => window.clearTimeout(timer)
  }, [keepMounted, closing])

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
            setClosing(false)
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
      <CollapsibleContent id={id} role={role} animation="collapse" inert={!open}>
        <ExitContent active={open || liveExit} content={children} />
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
  const rootRef = useRef<HTMLDivElement>(null)
  const [prevOpen, setPrevOpen] = useState(open)
  const [animated, setAnimated] = useState(false)
  const [closing, setClosing] = useState(false)
  const [present, setPresent] = useState(open)

  if (open !== prevOpen) {
    const wasOpen = prevOpen
    setPrevOpen(open)
    if (!animated) {
      setAnimated(true)
    }
    if (open) {
      if (!present) {
        setPresent(true)
      }
      if (closing) {
        setClosing(false)
      }
    } else if (wasOpen) {
      setClosing(true)
    }
  }

  useLayoutEffect(() => {
    if (closing && !canAnimateCollapseElement(rootRef.current)) {
      setClosing(false)
      if (!keepMounted) {
        setPresent(false)
      }
    }
  }, [closing, keepMounted])

  useEffect(() => {
    if (!closing) {
      return
    }
    const timer = window.setTimeout(() => {
      setClosing(false)
      if (!keepMounted) {
        setPresent(false)
      }
    }, 210)
    return () => window.clearTimeout(timer)
  }, [closing, keepMounted])

  if (!keepMounted && !present) {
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
          setClosing(false)
          if (!keepMounted) {
            setPresent(false)
          }
        }
      }}
      className={cn('orca-collapse-x shrink-0', className)}
    >
      <div className={cn('min-w-0 min-h-0 overflow-hidden', innerClassName)}>{children}</div>
    </div>
  )
}

/** `Collapse` for a nullable value: null closes it while the last content stays inert until the exit ends. */
function CollapsePresence<T>({
  value,
  children,
  ...props
}: Pick<CollapseProps, 'id' | 'role' | 'className'> & {
  value: T | null
  children: (value: T) => React.ReactNode
}): React.JSX.Element {
  const active = value !== null
  return (
    <Collapse {...props} open={active}>
      {active ? children(value) : null}
    </Collapse>
  )
}

export { Collapse, CollapsePresence, HorizontalCollapse }
