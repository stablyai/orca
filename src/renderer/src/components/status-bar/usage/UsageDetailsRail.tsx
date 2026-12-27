import React, { useCallback, useRef, useState } from 'react'
import { motionSafeScrollBehavior } from '@/hooks/theme/usePrefersReducedMotion'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  getDisplayedUsagePercentage,
  type UsagePercentageDisplay
} from '#shared/agent-usage/display/usage-percentage-display'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { ProviderIcon } from './provider-usage-labels'
import { USAGE_WAITING_BAR, UsageWaitingBars } from './UsageRosterSkeleton'
import type { UsageDetailsAgentSection } from './usage-details-model'

type ProviderId = ProviderRateLimits['provider']

const RAIL_SCROLL_TOP_RATIO = 0.3
const RAIL_SCROLL_TOLERANCE_PX = 1
const RAIL_URGENT_REMAINING_PERCENT = 10

export type UsageDetailsRailMetric = {
  text: string
  urgent: boolean
}

/** Format an agent's tightest reading for the slim left rail (or currency symbol / dash). */
export function formatRailMetric(
  section: Pick<UsageDetailsAgentSection, 'balanceLabel' | 'tightestRemaining'>,
  display: UsagePercentageDisplay
): UsageDetailsRailMetric {
  if (section.balanceLabel) {
    const currencySymbol = section.balanceLabel.match(/^[^\d\s]+/)?.[0] ?? '$'
    return { text: currencySymbol, urgent: false }
  }
  if (section.tightestRemaining <= 100) {
    const clampedRemaining = Math.max(0, Math.min(100, section.tightestRemaining))
    const usedPercent = 100 - clampedRemaining
    const displayed = getDisplayedUsagePercentage(usedPercent, display)
    const displayedRemaining = getDisplayedUsagePercentage(usedPercent, 'remaining')
    return {
      text: `${displayed}%`,
      urgent: displayedRemaining <= RAIL_URGENT_REMAINING_PERCENT
    }
  }
  return { text: '—', urgent: false }
}

/** Coordinate rail selection, click-to-jump scrolling, and scroll-spy tracking. */
export function useUsageDetailsRailScrollSpy(
  sections: readonly Pick<UsageDetailsAgentSection, 'provider'>[]
): {
  showRail: boolean
  activeProvider: ProviderId | null
  scrollContainerRef: React.RefObject<HTMLDivElement | null>
  setSectionRef: (provider: ProviderId, el: HTMLElement | null) => void
  handleRailSelect: (provider: ProviderId) => void
  handleBodyScroll: () => void
  handleBodyScrollEnd: () => void
  handleManualScrollIntent: () => void
} {
  const [activeProvider, setActiveProvider] = useState<ProviderId | null>(null)
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const sectionRefs = useRef<Map<ProviderId, HTMLElement>>(new Map())
  const railScrollPendingRef = useRef(false)

  const showRail = sections.length > 1
  const resolvedActiveProvider =
    activeProvider && sections.some((section) => section.provider === activeProvider)
      ? activeProvider
      : (sections[0]?.provider ?? null)

  const setSectionRef = useCallback((provider: ProviderId, el: HTMLElement | null): void => {
    if (el) {
      sectionRefs.current.set(provider, el)
    } else {
      sectionRefs.current.delete(provider)
    }
  }, [])

  const handleRailSelect = useCallback((provider: ProviderId): void => {
    const container = scrollContainerRef.current
    const section = sectionRefs.current.get(provider)
    if (!container || !section) {
      return
    }
    const { scrollTop, scrollHeight, clientHeight } = container
    const sectionTop = section.getBoundingClientRect().top - container.getBoundingClientRect().top
    const margin = Number.parseFloat(getComputedStyle(section).scrollMarginTop) || 0
    const top = Math.max(0, Math.min(scrollHeight - clientHeight, scrollTop + sectionTop - margin))
    const willScroll = Math.abs(top - scrollTop) >= RAIL_SCROLL_TOLERANCE_PX
    railScrollPendingRef.current = willScroll
    setActiveProvider(provider)
    container.scrollTo({ top, behavior: willScroll ? motionSafeScrollBehavior() : 'instant' })
  }, [])

  const handleBodyScroll = useCallback((): void => {
    const container = scrollContainerRef.current
    if (!showRail || !container || railScrollPendingRef.current) {
      return
    }
    const { scrollTop, clientHeight, scrollHeight } = container
    let provider = sections[0]?.provider
    if (scrollTop > 0) {
      if (scrollTop + clientHeight >= scrollHeight - RAIL_SCROLL_TOLERANCE_PX) {
        provider = sections.at(-1)?.provider ?? provider
      } else {
        const activationLine =
          container.getBoundingClientRect().top + clientHeight * RAIL_SCROLL_TOP_RATIO
        const current = sections.findLast(({ provider: id }) => {
          const section = sectionRefs.current.get(id)
          return section !== undefined && section.getBoundingClientRect().top <= activationLine
        })
        provider = current?.provider ?? provider
      }
    }
    if (provider && provider !== resolvedActiveProvider) {
      setActiveProvider(provider)
    }
  }, [resolvedActiveProvider, sections, showRail])

  const handleBodyScrollEnd = useCallback((): void => {
    if (railScrollPendingRef.current) {
      railScrollPendingRef.current = false
      handleBodyScroll()
    }
  }, [handleBodyScroll])

  const handleManualScrollIntent = useCallback((): void => {
    railScrollPendingRef.current = false
  }, [])

  return {
    showRail,
    activeProvider: resolvedActiveProvider,
    scrollContainerRef,
    setSectionRef,
    handleRailSelect,
    handleBodyScroll,
    handleBodyScrollEnd,
    handleManualScrollIntent
  }
}

/** Slim left jump rail showing each agent's real logo and tightest %. */
export function UsageDetailsRail({
  sections,
  display,
  activeProvider,
  onSelect
}: {
  sections: readonly UsageDetailsAgentSection[]
  display: UsagePercentageDisplay
  activeProvider: ProviderId | null
  onSelect: (provider: ProviderId) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <nav
      aria-label={t('auto.components.status.bar.UsageDetails.agentsRailAria', 'Agents')}
      data-usage-details-rail=""
      className="flex w-[52px] shrink-0 flex-col items-center gap-0.5 overflow-y-auto border-r border-border/80 pb-2 pt-1 scrollbar-sleek"
    >
      {sections.map((section) => {
        const isActive = activeProvider === section.provider
        const metric = formatRailMetric(section, display)
        const noReading = !section.balanceLabel && section.tightestRemaining > 100
        const readingState = noReading
          ? section.anyLoading
            ? t('auto.components.status.bar.UsageDetails.readingUsage', 'Reading usage…')
            : t('auto.components.status.bar.UsageRosterPanel.usageUnavailable', 'Usage unavailable')
          : null
        return (
          <button
            key={section.provider}
            type="button"
            data-usage-rail-item={section.provider}
            aria-label={readingState ? `${section.name}: ${readingState}` : section.name}
            aria-current={isActive ? 'location' : undefined}
            onClick={() => onSelect(section.provider)}
            className={cn(
              'relative grid w-11 shrink-0 cursor-pointer place-items-center gap-0.5 rounded-[8px] py-[5px] outline-none transition-[color,background-color,opacity] focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset',
              isActive
                ? 'bg-foreground/14 text-foreground'
                : 'text-muted-foreground hover:bg-foreground/4 hover:text-foreground'
            )}
          >
            <span className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-secondary">
              <ProviderIcon provider={section.provider} />
            </span>
            <span
              className={cn(
                'text-[10px] leading-tight tabular-nums',
                metric.urgent && 'text-destructive',
                noReading &&
                  section.anyLoading &&
                  !section.waiting &&
                  'animate-pulse motion-reduce:animate-none'
              )}
            >
              {section.waiting ? (
                <UsageWaitingBars className="flex h-[1.25em] items-center">
                  <span className={cn(USAGE_WAITING_BAR, 'h-2 w-5')} />
                </UsageWaitingBars>
              ) : (
                metric.text
              )}
            </span>
          </button>
        )
      })}
    </nav>
  )
}
