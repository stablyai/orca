import type React from 'react'
import { useComposedRefs } from 'radix-ui/internal'
import { useLayoutEffect, useRef, useState } from 'react'
import { cn } from '@/lib/class-names'
import { SettingsSubsectionHeader } from '../form-controls/SettingsFormControls'

// The card's side inset. Content that must span to the card edges cancels it with the bleed
// class; a bleeding row restores the inset on its own content with the row bleed class.
const SETTINGS_GROUP_INSET_CLASS = 'px-5'
export const SETTINGS_GROUP_BLEED_CLASS = '-mx-5'
export const SETTINGS_GROUP_ROW_BLEED_CLASS = '-mx-5 px-5'
// The one indent step for rows that sit under another row or an Advanced disclosure.
export const SETTINGS_GROUP_NESTED_INSET_CLASS = 'pl-5'
// A titled block in a card of several blocks; the card clips the first block's rule.
export const SETTINGS_GROUP_BLOCK_CLASS = 'space-y-3 border-t border-border py-4'
// A list of rows inside such a block.
export const SETTINGS_GROUP_LIST_CLASS = 'divide-y divide-border rounded-lg border border-border'

export function SettingsGroupInsetList({
  rowCount,
  label,
  children
}: {
  rowCount: number
  label: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div className={SETTINGS_GROUP_LIST_CLASS}>
      <SettingsGroupScrollRows
        rowCount={rowCount}
        label={label}
        inset
        rowsClassName="divide-y divide-border"
      >
        {children}
      </SettingsGroupScrollRows>
    </div>
  )
}

type SettingsGroupProps = {
  title?: React.ReactNode
  description?: React.ReactNode
  action?: React.ReactNode
  /** Lets a narrow header put the action under the title and description instead of beside them. */
  wrapAction?: boolean
  children?: React.ReactNode
  className?: string
  bodyClassName?: string
  bodyRef?: React.Ref<HTMLDivElement>
  /** Anchors the card, the same element a search for the group title lands on. */
  id?: string
  onHeaderClick?: (event: React.MouseEvent<HTMLDivElement>) => void
}

// Title sits outside the card so each group's start and end read at a glance.
export function SettingsGroup({
  id,
  title,
  description,
  action,
  wrapAction,
  children,
  className,
  bodyClassName,
  bodyRef,
  onHeaderClick
}: SettingsGroupProps): React.JSX.Element {
  const body = (
    <div
      ref={bodyRef}
      data-settings-group-body=""
      // SettingsNavigationRow sets data-settings-row-hover; its hover fill replaces the rules above and below it.
      className="-mt-px [&_[data-settings-row]:not([data-settings-group-body]_[data-settings-row]_*)]:border-t [&_[data-settings-row]:not([data-settings-group-body]_[data-settings-row]_*)]:border-t-border [&_[data-settings-row-hover]:hover]:border-t-transparent! [&_[data-settings-row-hover]:hover+[data-settings-row]]:border-t-transparent!"
    >
      {children}
    </div>
  )
  const card = (
    <div
      id={id}
      data-settings-group-card=""
      className={cn(
        // Search can filter out every row; hide the empty card but keep the header and its action.
        'overflow-hidden rounded-xl border border-border bg-card shadow-xs has-[>[data-settings-group-body]:empty]:hidden',
        SETTINGS_GROUP_INSET_CLASS,
        bodyClassName
      )}
    >
      {body}
    </div>
  )
  return (
    <section data-settings-group="" className={cn('space-y-3', className)}>
      {title ? (
        <SettingsGroupHeader
          title={title}
          description={description}
          action={action}
          wrapAction={wrapAction}
          onClick={onHeaderClick}
        />
      ) : null}
      {card}
    </section>
  )
}

// Shared so lists that must keep row identity across groups can draw the same header.
export function SettingsGroupHeader({
  title,
  description,
  action,
  wrapAction = false,
  className,
  onClick
}: Pick<SettingsGroupProps, 'title' | 'description' | 'action' | 'wrapAction' | 'className'> & {
  onClick?: (event: React.MouseEvent<HTMLDivElement>) => void
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'flex items-end justify-between gap-3',
        wrapAction && 'flex-wrap gap-y-2',
        className
      )}
      onClick={onClick}
    >
      <div className={cn('min-w-0 space-y-1', wrapAction && 'min-w-[min(15rem,100%)] flex-1')}>
        <h3 data-settings-group-heading="" className="text-settings-heading font-semibold">
          {title}
        </h3>
        {description ? (
          <p data-settings-group-description="" className="text-xs text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      {/* A wrapped action takes its own line and may not be wider than the pane. */}
      {action ? <div className={cn('shrink-0', wrapAction && 'max-w-full')}>{action}</div> : null}
    </div>
  )
}

/** Sub-rows under a parent row, one fixed step in and grouped by spacing, with no rules between them. */
export function SettingsGroupNestedRows({
  children,
  className
}: {
  children?: React.ReactNode
  className?: string
}): React.JSX.Element {
  return <div className={cn(SETTINGS_GROUP_NESTED_INSET_CLASS, className)}>{children}</div>
}

// Past this many rows a per-item list scrolls inside its card instead of growing the page.
export const SETTINGS_GROUP_SCROLL_ROW_LIMIT = 5

/**
 * Rows of a list that grows with every item (one per agent, say). Up to the limit they render
 * as plain rows; past it the list scrolls with the first five rows and the top half of the sixth
 * in view, so the cut-off row shows there is more.
 */
export function SettingsGroupScrollRows({
  rowCount,
  label,
  rowsRef,
  preserveRowState = false,
  showFullLastRow = false,
  inset = false,
  rowsClassName,
  children
}: {
  rowCount: number
  /** Names the list for a keyboard that scrolls it; include the visible heading text. */
  label: string
  /** Keep controls mounted when a live list crosses the scroll threshold. */
  preserveRowState?: boolean
  /** Show the entire sixth row when a partial preview would run into a fixed row below. */
  showFullLastRow?: boolean
  /** The element rows sit in, for lists that place retained row hosts themselves. */
  rowsRef?: React.Ref<HTMLDivElement>
  /** Rows of a list with its own frame (an inset or bordered list), not a SettingsGroup card: the
   *  scroller keeps to the list's edges and every shown child is a row, marked or not. */
  inset?: boolean
  /** On the element capped rows sit in, for row rules that select direct children (divide-y). */
  rowsClassName?: string
  children?: React.ReactNode
}): React.JSX.Element {
  const capped = rowCount > SETTINGS_GROUP_SCROLL_ROW_LIMIT + (showFullLastRow ? 1 : 0)
  if (!capped && !rowsRef && (rowCount === 0 || !(inset || rowsClassName || preserveRowState))) {
    return <>{children}</>
  }
  return (
    <CappedSettingsRows
      capped={capped}
      showFullLastRow={showFullLastRow}
      label={label}
      rowsRef={rowsRef}
      inset={inset}
      rowsClassName={rowsClassName}
    >
      {children}
    </CappedSettingsRows>
  )
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]'

function CappedSettingsRows({
  capped,
  showFullLastRow,
  label,
  rowsRef: externalRowsRef,
  inset,
  rowsClassName,
  children
}: {
  capped: boolean
  showFullLastRow: boolean
  label: string
  rowsRef?: React.Ref<HTMLDivElement>
  inset: boolean
  rowsClassName?: string
  children?: React.ReactNode
}): React.JSX.Element {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const rowsRef = useRef<HTMLDivElement>(null)
  const setRows = useComposedRefs(rowsRef, externalRowsRef)
  // Why: Tab reaches rows below the cap through their controls; read-only rows have none, so the
  // scroller itself takes focus for the arrow and page keys.
  const [scrollerFocusable, setScrollerFocusable] = useState(false)
  // Why: measure the sixth row instead of assuming a fixed height: Settings
  // density, a wrapped narrow row or an install line all change row heights. The height is
  // written straight to style, no re-render.
  // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- track() re-observes rows on the one ResizeObserver; cleanup disconnects it and both mutation observers.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    const rows = rowsRef.current
    if (!scroller || !rows) {
      return
    }
    if (!capped) {
      scroller.style.maxHeight = ''
      return
    }
    const leadingRows = (): HTMLElement[] => {
      const leading: HTMLElement[] = []
      for (const child of rows.children) {
        if (
          child instanceof HTMLElement &&
          (inset ? !child.hidden : child.hasAttribute('data-settings-row'))
        ) {
          leading.push(child)
          if (leading.length > SETTINGS_GROUP_SCROLL_ROW_LIMIT) {
            break
          }
        }
      }
      return leading
    }
    let watched: HTMLElement[] = []
    const fit = (): void => {
      const next = watched[SETTINGS_GROUP_SCROLL_ROW_LIMIT]
      const box = next?.getBoundingClientRect()
      const height = box
        ? box.top + box.height * (showFullLastRow ? 1 : 0.5) - rows.getBoundingClientRect().top
        : 0
      scroller.style.maxHeight = height > 0 ? `${height}px` : ''
    }
    const readFocusable = (): void =>
      setScrollerFocusable(rows.querySelector(FOCUSABLE_SELECTOR) === null)
    if (typeof ResizeObserver === 'undefined' || typeof MutationObserver === 'undefined') {
      watched = leadingRows()
      fit()
      readFocusable()
      return
    }
    // Why: only the first six rows set the cap, so
    // the one resize observer watches exactly those; the rows block alone would miss a row above
    // the boundary growing while one below shrinks. A child-list observer re-targets it when rows
    // are added, removed or replaced.
    const resize = new ResizeObserver(fit)
    const track = (): void => {
      const leading = leadingRows()
      for (const row of watched) {
        if (!leading.includes(row)) {
          resize.unobserve(row)
        }
      }
      for (const row of leading) {
        if (!watched.includes(row)) {
          resize.observe(row)
        }
      }
      watched = leading
      fit()
    }
    const children = new MutationObserver(track)
    children.observe(rows, { childList: true })
    track()
    const controls = new MutationObserver(readFocusable)
    controls.observe(rows, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['disabled', 'tabindex', 'href', 'contenteditable']
    })
    readFocusable()
    return () => {
      children.disconnect()
      controls.disconnect()
      resize.disconnect()
    }
  }, [capped, inset, showFullLastRow])
  return (
    // Why: the scroller bleeds to the card edges so the bar sits in the card's right inset. The
    // container gives 100cqi = the scroller's full width while 100% = its width minus a classic
    // scrollbar, so the end padding shrinks by exactly the bar and rows keep the card's columns.
    // An inset list has no card inset to bleed into; its rows carry their own padding.
    <div
      data-settings-scroll-rows={capped ? '' : undefined}
      className={cn(
        !capped ? 'contents' : 'relative',
        capped && !inset && `${SETTINGS_GROUP_BLEED_CLASS} @container`
      )}
    >
      <div
        ref={scrollerRef}
        data-settings-scroller={capped ? '' : undefined}
        {...(capped && scrollerFocusable
          ? { tabIndex: 0, role: 'group', 'aria-label': label }
          : {})}
        // Why: scroll-py-3 keeps a Tab-focused control and its ring clear of the scroller edge; the
        // persistent thumb shows rows sit below the cap.
        className={
          capped
            ? 'peer scrollbar-sleek scrollbar-sleek-persistent scroll-py-3 overflow-y-auto overscroll-contain outline-none'
            : 'contents'
        }
      >
        <div
          ref={setRows}
          className={cn(
            !capped && 'contents',
            capped && !inset && 'ps-5 pe-[max(0px,calc(1.25rem_-_100cqi_+_100%))]',
            rowsClassName
          )}
        >
          {children}
        </div>
      </div>
      {capped && scrollerFocusable ? (
        // Why: the scroller's own ring would run to the card edges; this one stays put with 6px
        // clear of the row column, ends at the scrollbar gutter and is inset so nothing clips it.
        // An outline, not a box-shadow ring, so forced-colors mode still draws it.
        <span
          aria-hidden
          className={cn(
            'pointer-events-none absolute inset-y-1 rounded-md peer-focus-visible:outline-2 peer-focus-visible:-outline-offset-2 peer-focus-visible:outline-ring',
            inset ? 'inset-x-1' : 'start-3 end-3'
          )}
        />
      ) : null}
    </div>
  )
}

/** A titled block inside a group's card; its rows keep the card's inset and rules. */
export function SettingsGroupSubsection({
  id,
  title,
  description,
  action,
  children
}: {
  id?: string
  title: React.ReactNode
  description?: React.ReactNode
  action?: React.ReactNode
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <div id={id} className="border-t border-border pt-4">
      <SettingsSubsectionHeader
        className="items-center pb-3"
        title={title}
        description={description}
        action={action}
      />
      {children}
    </div>
  )
}
