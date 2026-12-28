import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { TriangleAlert, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'

/** Stacks the pane's banners top to bottom and reserves their total height for the terminal. */
function layoutPaneTopBanners(pane: HTMLElement, leaving?: HTMLElement): void {
  let offset = 0
  let count = 0
  for (const banner of pane.querySelectorAll<HTMLElement>(':scope > .pane-top-banner')) {
    if (banner === leaving) {
      continue
    }
    banner.style.setProperty('--orca-pane-top-banner-offset', `${offset}px`)
    offset += banner.offsetHeight
    count += 1
  }
  const search = pane.querySelector<HTMLElement>(':scope > [data-terminal-search-root]')
  if (search && search !== leaving) {
    search.style.setProperty('--orca-pane-top-banner-offset', `${offset}px`)
  }
  if (count === 0) {
    pane.style.removeProperty('--orca-pane-top-banner-height')
  } else {
    pane.style.setProperty('--orca-pane-top-banner-height', `${offset}px`)
  }
}

/** The tab's pane-title overlay: a sibling layer of the panes that draws each pane's header. */
function paneTitleLayer(pane: HTMLElement): HTMLElement | null {
  return (
    pane
      .closest('[data-terminal-overlay-tab-id]')
      ?.querySelector<HTMLElement>(':scope > .pane-title-overlay-layer') ?? null
  )
}

/** A pane without a title bar floats its controls over its top row, from that overlay layer. */
function floatingPaneControls(pane: HTMLElement, layer: HTMLElement | null): HTMLElement | null {
  const leafId = pane.dataset.leafId
  return leafId && layer
    ? layer.querySelector<HTMLElement>(
        `.pane-title-bar[data-chromeless][data-pane-title-leaf-id="${CSS.escape(leafId)}"] .pane-title-actions`
      )
    : null
}

/** How far those controls reach in from the pane's right edge, so a quiet banner's action can clear them. */
function measureControlsInset(banner: HTMLElement, controls: HTMLElement | null): void {
  const bar = controls?.closest('.pane-title-bar')
  // Why from the bar's own edge: the overlay repositions after the pane resizes, so page coordinates can be a frame stale.
  const inset =
    controls && bar ? bar.getBoundingClientRect().right - controls.getBoundingClientRect().left : 0
  banner.style.setProperty('--orca-pane-top-banner-controls-inset', `${Math.ceil(inset)}px`)
}

/** Reserves the banner's height at the top of its pane so the terminal refits below it. */
export function useReservePaneTopSpace(active = true): React.RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const banner = ref.current
    const pane = banner?.parentElement
    if (!active || !banner || !pane) {
      return
    }
    const layer = paneTitleLayer(pane)
    // Why the whole pane: two banners can share it, so each one's height moves the ones below.
    const reserve = (): void => {
      layoutPaneTopBanners(pane)
      measureControlsInset(banner, floatingPaneControls(pane, layer))
    }
    const resizes = new ResizeObserver(reserve)
    resizes.observe(banner)
    // Why watch the overlay: its header can mount after this banner, gain or lose its title bar, or add
    // Hand off and Continue in chat once the agent is detected.
    const headers = new MutationObserver(reserve)
    if (layer) {
      headers.observe(layer, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['data-chromeless']
      })
    }
    reserve()
    return () => {
      headers.disconnect()
      resizes.disconnect()
      // Why exclude this banner: React runs this before it takes the node out of the pane.
      layoutPaneTopBanners(pane, banner)
    }
  }, [active])
  return ref
}

export function PaneBannerLearnMore({ onClick }: { onClick: () => void }): React.JSX.Element {
  const t = useTranslate()
  return (
    <button
      type="button"
      className="text-foreground underline underline-offset-2 hover:text-foreground/80"
      onClick={onClick}
    >
      {t('terminal.paneTopBanner.learnMore', 'Learn more')}
    </button>
  )
}

/** `quiet` is one muted line on the pane's own background, for state the user may ignore. */
type PaneTopBannerTone = 'warning' | 'neutral' | 'accent' | 'quiet'

const TONE_CLASSES: Record<
  Exclude<PaneTopBannerTone, 'quiet'>,
  { stripClass: string; iconClass: string }
> = {
  warning: {
    stripClass:
      'border-status-warning-border bg-background bg-[linear-gradient(var(--status-warning-background),var(--status-warning-background))]',
    iconClass: 'text-status-warning'
  },
  neutral: {
    stripClass: 'border-border bg-card',
    iconClass: 'text-muted-foreground'
  },
  accent: {
    stripClass:
      'border-theme-accent/30 bg-background bg-[linear-gradient(color-mix(in_srgb,var(--color-theme-accent)_10%,transparent),color-mix(in_srgb,var(--color-theme-accent)_10%,transparent))]',
    iconClass: 'text-theme-accent'
  }
}

export type PaneTopBannerProps = {
  title: React.ReactNode
  /** Quiet tone only: progressively shorter titles tried in order when `title` overflows its slot. */
  narrowTitles?: React.ReactNode[]
  /** Moves the live region to one hidden node that announces this; pass it (empty until there is news) in every phase so the node persists. */
  announcement?: string
  body?: React.ReactNode
  tone?: PaneTopBannerTone
  /** Replaces the warning icon; neutral and accent show none without it. */
  icon?: LucideIcon
  /** A short label set before the title, e.g. what kind of pane this is. */
  badge?: string
  /** Optional tooltip shown on hover/focus of the badge. */
  badgeTooltip?: string
  primaryAction: React.ReactNode
  /** Quiet tone only: `start` sets the action right after the title, clear of controls over the pane's top-right corner. */
  actionPlacement?: 'start' | 'end'
  /** Quiet tone only: the share of time left, drawn as a line along the bottom edge. */
  progress?: number
  onDismiss?: () => void
  onDontShowAgain?: () => void
  onShown?: () => void
}

/** The strip across the top of a terminal pane, with its actions and optional Dismiss; neutral is plain state, without the warning icon. */
export function PaneTopWarningBanner(props: PaneTopBannerProps): React.JSX.Element {
  const ref = useReservePaneTopSpace()
  return <PaneTopBanner {...props} ref={ref} className="pane-top-banner" />
}

function BannerLiveRegion({ announcement }: { announcement: string }): React.JSX.Element {
  const [primed, setPrimed] = useState(false)

  useEffect(() => {
    // A running worker can finish before Chromium registers the empty live region.
    let timeout: number | undefined
    const frame = requestAnimationFrame(() => {
      timeout = window.setTimeout(() => setPrimed(true), 150)
    })
    return () => {
      cancelAnimationFrame(frame)
      window.clearTimeout(timeout)
    }
  }, [])

  return (
    <span role="status" className="sr-only">
      {primed ? announcement : ''}
    </span>
  )
}

// Right edge of the laid-out content; children that clip themselves (a truncating worker name) count by their box.
function contentRight(el: Element): number {
  let right = -Infinity
  for (const child of el.childNodes) {
    if (child instanceof Text) {
      const range = document.createRange()
      range.selectNodeContents(child)
      right = Math.max(right, range.getBoundingClientRect().right)
    } else if (child instanceof Element) {
      const box = child.getBoundingClientRect().right
      right = Math.max(
        right,
        getComputedStyle(child).overflowX === 'visible' ? Math.max(box, contentRight(child)) : box
      )
    }
  }
  return right
}

function titleOverflows(el: HTMLElement | null): boolean {
  if (!el) {
    return false
  }
  if (el.scrollWidth > el.clientWidth) {
    return true
  }
  // Why fractional: scrollWidth and clientWidth round, so a sub-pixel overflow still ellipsizes the countdown unseen.
  const style = getComputedStyle(el)
  const inner =
    el.getBoundingClientRect().right -
    Number.parseFloat(style.borderRightWidth) -
    Number.parseFloat(style.paddingRight)
  return contentRight(el) > inner + 0.01
}

function useFitTitleTier(
  titleRef: React.RefObject<HTMLParagraphElement | null>,
  tierCount: number,
  resetKey: string,
  enabled: boolean
): { tier: number; overflowed: boolean } {
  const [tier, setTier] = useState(0)
  const [overflowed, setOverflowed] = useState(false)
  const stateRef = useRef({ tier: 0, width: -1, key: resetKey })

  useLayoutEffect(() => {
    if (!enabled) {
      return
    }
    if (stateRef.current.key !== resetKey) {
      stateRef.current.key = resetKey
      if (tier !== 0) {
        stateRef.current.tier = 0
        setTier(0)
        return
      }
    }
    stateRef.current.tier = tier
    const overflows = titleOverflows(titleRef.current)
    if (tier < tierCount - 1 && overflows) {
      setTier(tier + 1)
    } else {
      setOverflowed(overflows)
    }
  }, [tier, tierCount, resetKey, titleRef, enabled])

  useEffect(() => {
    const titleEl = enabled ? titleRef.current : null
    const banner = titleEl?.parentElement
    if (!titleEl || !banner) {
      return
    }
    const step = (): void => {
      const overflows = titleOverflows(titleEl)
      if (stateRef.current.tier < tierCount - 1 && overflows) {
        setTier((c) => Math.min(c + 1, tierCount - 1))
      } else {
        setOverflowed(overflows)
      }
    }
    const resizes = new ResizeObserver(([entry]) => {
      const width = Math.round(entry?.contentRect.width ?? 0)
      if (width <= 0 || width === stateRef.current.width) {
        return
      }
      const grew = stateRef.current.width >= 0 && width > stateRef.current.width
      stateRef.current.width = width
      if (grew && stateRef.current.tier > 0) {
        setTier(0)
      } else {
        step()
      }
    })
    const mutations = new MutationObserver(step)
    resizes.observe(banner)
    resizes.observe(titleEl)
    mutations.observe(titleEl, { characterData: true, childList: true, subtree: true })
    return () => {
      mutations.disconnect()
      resizes.disconnect()
    }
  }, [titleRef, tierCount, enabled])

  return { tier: Math.min(tier, Math.max(0, tierCount - 1)), overflowed }
}

/** The pane-top banner's look without the terminal's height reservation, for panes that lay it out in flow. */
export function PaneTopBanner({
  title,
  narrowTitles,
  announcement,
  body,
  tone = 'warning',
  icon,
  badge,
  badgeTooltip,
  primaryAction,
  actionPlacement = 'end',
  progress,
  onDismiss,
  onDontShowAgain,
  onShown,
  ref,
  className
}: PaneTopBannerProps & {
  ref?: React.Ref<HTMLDivElement>
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const titleRef = useRef<HTMLParagraphElement>(null)
  const titleTiers = tone === 'quiet' && narrowTitles?.length ? [title, ...narrowTitles] : [title]
  // Keep quiet banners strictly single-line (h-8): try shorter narrowTitles, then ellipsize with a tooltip.
  const { tier: activeTier, overflowed } = useFitTitleTier(
    titleRef,
    tone === 'quiet' ? titleTiers.length : 1,
    `${intlLocale}:${badge ?? ''}:${titleTiers.length}`,
    tone === 'quiet'
  )
  useEffect(() => {
    onShown?.()
  }, [onShown])
  if (tone === 'quiet') {
    const quietBadge = badge ? (
      <Badge
        variant="paneQuietLabel"
        className="mr-1 shrink-0 @max-[22rem]:mr-0"
        tabIndex={badgeTooltip ? 0 : undefined}
      >
        {badge}
      </Badge>
    ) : null
    const titleParagraph = (
      <p
        ref={titleRef}
        className={cn(
          'min-w-0 truncate text-muted-foreground',
          actionPlacement === 'end' ? 'flex-1' : '@max-[22rem]:-mr-1'
        )}
      >
        {titleTiers[activeTier]}
      </p>
    )
    const showTitleTooltip = typeof title === 'string' && (activeTier > 0 || overflowed)
    return (
      <div
        ref={ref}
        role={announcement === undefined ? 'status' : undefined}
        data-tone="quiet"
        className={cn(
          // Why these insets: the text starts at the terminal's first column, and the content ends where the terminal's last
          // column does or, under floating pane controls, clear of them.
          'group/banner @container relative flex h-8 items-center overflow-hidden bg-quiet-banner-surface pl-(--pane-padding-x,4px) pr-[max(var(--pane-padding-x,4px),var(--orca-pane-top-banner-controls-inset,0px))] text-xs',
          actionPlacement === 'start' ? 'gap-1' : 'gap-2',
          className
        )}
      >
        {announcement === undefined ? null : <BannerLiveRegion announcement={announcement} />}
        {quietBadge && badgeTooltip ? (
          <Tooltip>
            <TooltipTrigger asChild>{quietBadge}</TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={4}>
              {badgeTooltip}
            </TooltipContent>
          </Tooltip>
        ) : (
          quietBadge
        )}
        {showTitleTooltip ? (
          <Tooltip>
            <TooltipTrigger asChild>{titleParagraph}</TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={4}>
              {title}
            </TooltipContent>
          </Tooltip>
        ) : (
          titleParagraph
        )}
        {primaryAction}
        {progress === undefined ? null : (
          <span
            aria-hidden="true"
            className="absolute inset-x-0 -bottom-px h-0.5 origin-left bg-theme-accent opacity-70 transition-transform duration-1000 ease-linear motion-reduce:transition-none"
            style={{ transform: `scaleX(${Math.min(1, Math.max(0, progress))})` }}
          />
        )}
      </div>
    )
  }
  const Icon = icon ?? (tone === 'warning' ? TriangleAlert : null)
  const toneClasses = TONE_CLASSES[tone]

  return (
    <div
      ref={ref}
      role={announcement === undefined ? 'status' : undefined}
      // Why pr-24: an agent pane floats four controls (hand off, chat, split, close) over its top-right corner.
      className={cn(
        '@container border-b py-2 pr-24 pl-3 text-xs',
        toneClasses.stripClass,
        className
      )}
    >
      {announcement === undefined ? null : <BannerLiveRegion announcement={announcement} />}
      {/* Wrap actions in narrow panes using disjoint container-query properties so unlayered utilities cannot override them. */}
      <div className="@[44rem]:flex @[44rem]:items-center @[44rem]:gap-2">
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          {Icon ? (
            // mt-px, not the 2px that centers the box: glyphs like Timer and TriangleAlert carry their
            // weight low, so they sit optically centered on the first line only a pixel higher.
            <Icon
              className={cn('mt-px size-4 shrink-0', toneClasses.iconClass)}
              aria-hidden="true"
            />
          ) : null}
          <div className="min-w-0 leading-5">
            <p className="font-medium text-foreground">
              {badge ? (
                <Badge variant="paneLabel" className="mr-1.5">
                  {badge}
                </Badge>
              ) : null}
              {title}
            </p>
            {body ? <p className="text-muted-foreground">{body}</p> : null}
          </div>
        </div>
        <div
          className={cn(
            'flex flex-wrap items-center gap-1 @[44rem]:shrink-0 @max-[44rem]:mt-1.5',
            Icon && '@max-[44rem]:pl-6.5'
          )}
        >
          {primaryAction}
          {onDontShowAgain ? (
            <Button type="button" variant="ghost" size="xs" onClick={onDontShowAgain}>
              {t('terminal.paneTopBanner.dontShowAgain', "Don't show again")}
            </Button>
          ) : null}
          {onDismiss ? (
            <Button type="button" variant="ghost" size="xs" onClick={onDismiss}>
              {t('terminal.paneTopBanner.dismiss', 'Dismiss')}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  )
}
