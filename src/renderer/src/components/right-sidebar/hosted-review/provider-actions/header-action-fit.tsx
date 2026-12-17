import React, { createContext, useContext, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Button } from '@/components/ui/button'

/** How far the header action steps down: full, then no icon. It never loses its label. */
export type HeaderActionFit = 0 | 1

const FitContext = createContext<HeaderActionFit>(0)
const FITS: HeaderActionFit[] = [0, 1]

function px(value: string): number {
  return Number.parseFloat(value) || 0
}

/**
 * Room left for the action on the row with Refresh in the menu: the row minus its other buttons,
 * gaps and the #N link at its narrowest. Measured the same whether the action sits on the row or
 * below it.
 */
function actionRoom(row: HTMLElement): number | null {
  const link = row.querySelector<HTMLElement>('[data-fit-link]')
  const number = link?.querySelector<HTMLElement>('[data-fit-number]')
  if (!link || !number) {
    return null
  }
  const others = [...row.children].filter(
    (el): el is HTMLElement =>
      el instanceof HTMLElement &&
      !el.hasAttribute('data-fit-refresh') &&
      !el.hasAttribute('data-fit-action')
  )
  const fixed = others
    .filter((el) => el !== link)
    .reduce((sum, el) => {
      const style = getComputedStyle(el)
      return sum + el.offsetWidth + px(style.marginLeft) + px(style.marginRight)
    }, 0)
  const linkStyle = getComputedStyle(link)
  const linkGap = px(linkStyle.columnGap)
  // The state icon is an SVG, which has no offsetWidth.
  const iconWidth = link.firstElementChild?.getBoundingClientRect().width ?? 0
  // A visible repo slug truncates to nothing, so only its gap counts.
  const slugGap = link.children.length > 2 && link.children[1].getClientRects().length ? linkGap : 0
  const linkMin =
    px(linkStyle.marginLeft) +
    px(linkStyle.paddingLeft) +
    iconWidth +
    linkGap +
    slugGap +
    number.offsetWidth +
    px(linkStyle.paddingRight)
  // One gap per child besides the action's own.
  const gaps = px(getComputedStyle(row).columnGap) * others.length
  return row.clientWidth - fixed - linkMin - gaps
}

export type HeaderActionLayout = {
  fit: HeaderActionFit
  refreshInMenu: boolean
  /** The action sits on its own line below the #N row. */
  wrapped: boolean
}

/**
 * Tries each labeled form in order (full, text only) with Refresh on the row, then again with
 * Refresh in the menu. When none fits, the action moves to its own line, without its icon only if
 * that line is too narrow, and Refresh returns to the row if it fits there. `widths` are the shown
 * action's widths per form.
 */
export function pickHeaderActionFit(
  widths: readonly number[],
  refreshWidth: number,
  room: number,
  gap: number,
  lineWidth: number
): HeaderActionLayout {
  const fitsIn = (space: number) => FITS.find((f) => (widths[f] ?? 0) <= space + 0.5)
  const withRefresh = fitsIn(room - refreshWidth - gap)
  if (withRefresh !== undefined) {
    return { fit: withRefresh, refreshInMenu: false, wrapped: false }
  }
  const inMenu = fitsIn(room)
  if (inMenu !== undefined) {
    return { fit: inMenu, refreshInMenu: true, wrapped: false }
  }
  const fit = (widths[0] ?? 0) <= lineWidth + 0.5 ? 0 : 1
  return { fit, refreshInMenu: refreshWidth > room + 0.5, wrapped: true }
}

const ON_ROW: HeaderActionLayout = { fit: 0, refreshInMenu: false, wrapped: false }

/**
 * Picks one layout per row width, measured against the shown action at each form (the hidden probe).
 * The action keeps its label: when the row is too narrow it moves to its own line instead.
 */
export function useHeaderActionFit(hasAction: boolean) {
  const rowRef = useRef<HTMLDivElement | null>(null)
  // The probe element lives in state: it is handed down as a callback ref.
  const [probe, setProbe] = useState<HTMLDivElement | null>(null)
  const [layout, setLayout] = useState<HeaderActionLayout>(ON_ROW)
  useLayoutEffect(() => {
    const row = rowRef.current
    if (!row || !probe) {
      return
    }
    const measure = () => {
      const room = hasAction ? actionRoom(row) : null
      if (room === null) {
        setLayout(ON_ROW)
        return
      }
      const [refresh, ...forms] = [...probe.children].map((el) =>
        el instanceof HTMLElement ? el.offsetWidth : 0
      )
      const next = pickHeaderActionFit(
        forms,
        refresh,
        room,
        px(getComputedStyle(row).columnGap),
        row.clientWidth
      )
      setLayout((prev) =>
        prev.fit === next.fit &&
        prev.refreshInMenu === next.refreshInMenu &&
        prev.wrapped === next.wrapped
          ? prev
          : next
      )
    }
    measure()
    // Commit before paint, so a changed label never shows a frame at the old layout.
    const remeasure = () => flushSync(measure)
    // The probe resizes when fonts load or the copy changes; the row when the sidebar does.
    const observer = new ResizeObserver(remeasure)
    observer.observe(row)
    observer.observe(probe)
    const number = row.querySelector('[data-fit-number]')
    if (number) {
      observer.observe(number)
    }
    // The back button or repo name can appear without the row resizing.
    const mutations = new MutationObserver(remeasure)
    mutations.observe(row, { childList: true, subtree: true })
    return () => {
      observer.disconnect()
      mutations.disconnect()
    }
  }, [probe, hasAction])
  return { rowRef, onProbe: setProbe, ...layout }
}

/** Refresh and the shown action at each form, out of view, for useHeaderActionFit to measure. */
export function HeaderActionProbe({
  onProbe,
  refreshIcon,
  children
}: {
  onProbe: (el: HTMLDivElement | null) => void
  refreshIcon: React.ReactNode
  children: React.ReactNode
}) {
  return (
    // Clipped to nothing, so the probe never widens what scrolls around the header.
    <div
      aria-hidden
      inert
      className="pointer-events-none invisible absolute inset-x-0 top-0 h-0 overflow-hidden"
    >
      <div ref={onProbe} className="flex w-max items-start">
        {/* Refresh is an icon-toolbar square. */}
        <Button type="button" variant="ghost-muted" size="icon-toolbar" tabIndex={-1}>
          {refreshIcon}
        </Button>
        {FITS.map((f) => (
          <HeaderActionGroup key={f} fit={f}>
            {children}
          </HeaderActionGroup>
        ))}
      </div>
    </div>
  )
}

/** The header action at a given form, laid out the same on the row, on its own line and in the probe. */
export function HeaderActionGroup(p: {
  fit: HeaderActionFit
  children: React.ReactNode
  'data-fit-action'?: boolean
}) {
  return (
    <div data-fit-action={p['data-fit-action']} className="flex shrink-0 items-center gap-1.5">
      <FitContext.Provider value={p.fit}>{p.children}</FitContext.Provider>
    </div>
  )
}

/** A header action's icon and label at the row's current fit. */
export function FitLabel(p: { icon: React.ReactNode; label: string }) {
  const fit = useContext(FitContext)
  return (
    <>
      {fit === 0 && p.icon}
      <span>{p.label}</span>
    </>
  )
}

/** A toolbar button whose label steps down with the header. */
export function FitButton({
  label,
  icon,
  ...rest
}: Omit<React.ComponentProps<typeof Button>, 'size' | 'children'> & {
  label: string
  icon: React.ReactNode
}) {
  return (
    <Button {...rest} size="toolbar">
      <FitLabel icon={icon} label={label} />
    </Button>
  )
}
