import React, { createContext, useContext, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'

/** How far the header action steps down: full label, short label, no icon, icon only. */
export type HeaderActionFit = 0 | 1 | 2 | 3

const FitContext = createContext<HeaderActionFit>(0)
const FITS: HeaderActionFit[] = [0, 1, 2, 3]

function px(value: string): number {
  return Number.parseFloat(value) || 0
}

/**
 * Room left for the action with Refresh in the menu: the row minus its fixed buttons, gaps and the
 * #N link at its narrowest.
 */
function actionRoom(row: HTMLElement): number | null {
  const link = row.querySelector<HTMLElement>('[data-fit-link]')
  const number = link?.querySelector<HTMLElement>('[data-fit-number]')
  if (!link || !number || !row.querySelector('[data-fit-action]')) {
    return null
  }
  const children = [...row.children].filter(
    (el): el is HTMLElement => el instanceof HTMLElement && !el.hasAttribute('data-fit-refresh')
  )
  const fixed = children
    .filter((el) => el !== link && !el.hasAttribute('data-fit-action'))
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
  const gaps = px(getComputedStyle(row).columnGap) * (children.length - 1)
  return row.clientWidth - fixed - linkMin - gaps
}

/**
 * Tries each form in order (full, short, text only) with Refresh on the row, then again with Refresh
 * in the menu, before icon only. `widths` are the probe's widths per form; Refresh is as wide as the
 * icon-only form plus a gap.
 */
export function pickHeaderActionFit(
  widths: readonly number[],
  room: number,
  gap: number
): { fit: HeaderActionFit; refreshInMenu: boolean } {
  const fitsIn = (space: number) => FITS.find((f) => (widths[f] ?? 0) <= space + 0.5) ?? 3
  const withRefresh = fitsIn(room - (widths[3] ?? 0) - gap)
  return withRefresh === 3
    ? { fit: fitsIn(room), refreshInMenu: true }
    : { fit: withRefresh, refreshInMenu: false }
}

/**
 * Picks one form per row width, measured against the longest action (the hidden probe), so every
 * state reads the same at a given width and changing state never changes the form. Refresh stays on
 * the row while the action keeps a text label; before the action goes icon only, Refresh moves into
 * the menu.
 */
export function useHeaderActionFit() {
  const rowRef = useRef<HTMLDivElement | null>(null)
  // The probe element lives in state: it is handed down as a callback ref.
  const [probe, setProbe] = useState<HTMLDivElement | null>(null)
  const [fit, setFit] = useState<HeaderActionFit>(0)
  const [refreshInMenu, setRefreshInMenu] = useState(false)
  useLayoutEffect(() => {
    const row = rowRef.current
    if (!row || !probe) {
      return
    }
    const measure = () => {
      const room = actionRoom(row)
      if (room === null) {
        setRefreshInMenu(false)
        return
      }
      const widths = [...probe.children].map((el) =>
        el instanceof HTMLElement ? el.offsetWidth : 0
      )
      // Refresh is an icon-toolbar square, the same width as the icon-only action.
      const next = pickHeaderActionFit(widths, room, px(getComputedStyle(row).columnGap))
      setRefreshInMenu(next.refreshInMenu)
      setFit(next.fit)
    }
    measure()
    // The probe resizes when fonts load or the copy changes; the row when the sidebar does.
    const observer = new ResizeObserver(measure)
    observer.observe(row)
    observer.observe(probe)
    const number = row.querySelector('[data-fit-number]')
    if (number) {
      observer.observe(number)
    }
    // The action, back button or repo name can appear without the row resizing.
    const mutations = new MutationObserver(measure)
    mutations.observe(row, { childList: true, subtree: true })
    return () => {
      observer.disconnect()
      mutations.disconnect()
    }
  }, [probe])
  return { rowRef, onProbe: setProbe, fit, refreshInMenu }
}

/** The longest action at each form, out of view, for useHeaderActionFit to measure. */
export function HeaderActionProbe({
  onProbe,
  icon,
  label,
  short
}: {
  onProbe: (el: HTMLDivElement | null) => void
  icon: React.ReactNode
  label: string
  short: string
}) {
  return (
    // Clipped to nothing, so the probe never widens what scrolls around the header.
    <div
      aria-hidden
      inert
      className="pointer-events-none invisible absolute inset-x-0 top-0 h-0 overflow-hidden"
    >
      <div ref={onProbe} className="flex w-max items-start">
        {FITS.map((f) => (
          <FitContext.Provider key={f} value={f}>
            <Button
              type="button"
              variant="default"
              size={f === 3 ? 'icon-toolbar' : 'toolbar'}
              tabIndex={-1}
            >
              <FitLabel icon={icon} label={label} short={short} />
            </Button>
          </FitContext.Provider>
        ))}
      </div>
    </div>
  )
}

export function HeaderActionFitProvider(p: { fit: HeaderActionFit; children: React.ReactNode }) {
  return <FitContext.Provider value={p.fit}>{p.children}</FitContext.Provider>
}

/** A header action's icon and label at the row's current fit; icon only keeps the label for readers. */
export function FitLabel(p: { icon: React.ReactNode; label: string; short?: string }) {
  const fit = useContext(FitContext)
  if (fit >= 3) {
    return (
      <>
        {p.icon}
        <span className="sr-only">{p.label}</span>
      </>
    )
  }
  return (
    <>
      {fit < 2 && p.icon}
      <span>{fit >= 1 && p.short ? p.short : p.label}</span>
    </>
  )
}

/** Names an icon-only header action on hover and focus. */
export function FitTooltip(p: { label: string; children: React.ReactElement }) {
  const fit = useContext(FitContext)
  if (fit < 3) {
    return p.children
  }
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>{p.children}</TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={4}>
          {p.label}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

/** Whether the header shows actions as icons only, for wrappers that build their own tooltip. */
export function useIconOnlyHeaderAction(): boolean {
  return useContext(FitContext) >= 3
}

/** A toolbar button that steps down with the header; icon only turns it into a 28px square. */
export function FitButton({
  label,
  short,
  icon,
  tooltip = true,
  ...rest
}: Omit<React.ComponentProps<typeof Button>, 'size' | 'children'> & {
  label: string
  short?: string
  icon: React.ReactNode
  /** Off when a wrapper already gives the button a tooltip. */
  tooltip?: boolean
}) {
  const iconOnly = useIconOnlyHeaderAction()
  const button = (
    <Button {...rest} size={iconOnly ? 'icon-toolbar' : 'toolbar'}>
      <FitLabel icon={icon} label={label} short={short} />
    </Button>
  )
  return tooltip ? <FitTooltip label={label}>{button}</FitTooltip> : button
}
