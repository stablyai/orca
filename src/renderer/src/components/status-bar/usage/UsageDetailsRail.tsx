import React, { useCallback, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  getDisplayedUsagePercentage,
  type UsagePercentageDisplay
} from '../../../../../shared/agent-usage/display/usage-percentage-display'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { ProviderIcon } from './provider-usage-panel'
import type { UsageDetailsAgentSection } from './usage-details-model'

type ProviderId = ProviderRateLimits['provider']

export const RAIL_SCROLL_TOP_THRESHOLD_PX = 40
const RAIL_BOTTOM_TOLERANCE_PX = 8
const RAIL_URGENT_REMAINING_PERCENT = 10
const RAIL_CLICK_LOCK_MS = 800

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

/** Pick the active rail agent from section top offsets, keeping a clicked bottom agent selected. */
export function resolveScrollSpyProvider(
  entries: readonly { provider: ProviderId; relativeTop: number }[],
  options: {
    scrollTop: number
    clientHeight: number
    scrollHeight: number
    lockedProvider: ProviderId | null
    lockActive: boolean
  }
): { provider: ProviderId | null; keepLock: boolean } {
  if (entries.length === 0) {
    return { provider: null, keepLock: false }
  }
  const atBottom =
    options.scrollHeight > options.clientHeight &&
    options.scrollTop + options.clientHeight >= options.scrollHeight - RAIL_BOTTOM_TOLERANCE_PX
  if (
    options.lockedProvider &&
    entries.some((entry) => entry.provider === options.lockedProvider) &&
    (options.lockActive || atBottom)
  ) {
    return { provider: options.lockedProvider, keepLock: true }
  }
  let current: ProviderId | null = null
  for (const entry of entries) {
    if (entry.relativeTop <= RAIL_SCROLL_TOP_THRESHOLD_PX) {
      current = entry.provider
    }
  }
  return { provider: current ?? entries[0].provider, keepLock: false }
}

/** Coordinate rail selection, click-to-jump scrolling, and scroll-spy tracking. */
export function useUsageDetailsRailScrollSpy(sections: readonly UsageDetailsAgentSection[]): {
  showRail: boolean
  activeProvider: ProviderId | null
  scrollContainerRef: React.RefObject<HTMLDivElement | null>
  setSectionRef: (provider: ProviderId, el: HTMLElement | null) => void
  handleRailSelect: (provider: ProviderId) => void
  handleBodyScroll: () => void
  handleManualScrollIntent: () => void
} {
  const [activeProvider, setActiveProvider] = useState<ProviderId | null>(null)
  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const sectionRefs = useRef<Map<ProviderId, HTMLElement>>(new Map())
  const clickLockRef = useRef<{ provider: ProviderId; until: number } | null>(null)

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
    setActiveProvider(provider)
    clickLockRef.current = { provider, until: Date.now() + RAIL_CLICK_LOCK_MS }
    const sectionEl = sectionRefs.current.get(provider)
    if (!sectionEl) {
      return
    }
    const reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    sectionEl.scrollIntoView({ block: 'start', behavior: reducedMotion ? 'auto' : 'smooth' })
  }, [])

  const handleBodyScroll = useCallback((): void => {
    const container = scrollContainerRef.current
    if (!showRail || !container) {
      return
    }
    const containerTop = container.getBoundingClientRect().top
    const entries: { provider: ProviderId; relativeTop: number }[] = []
    for (const section of sections) {
      const el = sectionRefs.current.get(section.provider)
      if (el) {
        entries.push({
          provider: section.provider,
          relativeTop: el.getBoundingClientRect().top - containerTop
        })
      }
    }
    const lock = clickLockRef.current
    const result = resolveScrollSpyProvider(entries, {
      scrollTop: container.scrollTop,
      clientHeight: container.clientHeight,
      scrollHeight: container.scrollHeight,
      lockedProvider: lock?.provider ?? null,
      lockActive: lock !== null && Date.now() < lock.until
    })
    if (!result.keepLock) {
      clickLockRef.current = null
    }
    if (result.provider && result.provider !== resolvedActiveProvider) {
      setActiveProvider(result.provider)
    }
  }, [resolvedActiveProvider, sections, showRail])

  const handleManualScrollIntent = useCallback((): void => {
    clickLockRef.current = null
  }, [])

  return {
    showRail,
    activeProvider: resolvedActiveProvider,
    scrollContainerRef,
    setSectionRef,
    handleRailSelect,
    handleBodyScroll,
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
            className="relative flex w-11 cursor-pointer flex-col items-center gap-0.5 rounded-md py-[5px] text-foreground transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {isActive ? (
              <span
                aria-hidden
                data-usage-rail-indicator=""
                className="absolute -left-1 bottom-1.5 top-1.5 w-[2px] rounded-full bg-foreground"
              />
            ) : null}
            <span className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-secondary">
              <ProviderIcon provider={section.provider} />
            </span>
            <span
              className={cn(
                'text-[10px] leading-tight tabular-nums',
                metric.urgent ? 'text-destructive' : 'text-muted-foreground',
                noReading && section.anyLoading && 'animate-pulse motion-reduce:animate-none'
              )}
            >
              {metric.text}
            </span>
          </button>
        )
      })}
    </nav>
  )
}
