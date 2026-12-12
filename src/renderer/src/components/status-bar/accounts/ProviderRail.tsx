import React, { useLayoutEffect, useRef } from 'react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getUsageRowProviderName } from '../usage/usage-chip-title'
import type { PickerView } from './AccountPickerGroup'
import { formatApiSpend } from '../../../../../shared/agent-usage/display/api-spend-format'
import { getUsageHeadlineSection, shortUsageLabel } from '../usage/usage-headline-sections'
import { getUsageHealthTone } from '../usage/usage-health-tone'
import {
  formatBareUsagePercentage,
  formatUsagePercentageLabel
} from '../usage/usage-percentage-label'
import { formatBalanceOnlyLabel } from '../usage/format-compact-extra-usage'
import { ProviderIcon } from '../usage/provider-usage-panel'
type ProviderId = ProviderRateLimits['provider']
export function supportsAccounts(provider: ProviderId): boolean {
  return provider === 'codex' || provider === 'claude' || provider === 'antigravity'
}

export function ProviderRail({
  picker,
  providers,
  onProviderChange
}: {
  picker: PickerView
  providers: ProviderRateLimits[]
  onProviderChange: (provider: ProviderId) => void
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const { usagePercentageDisplay: display } = picker.controller
  const active = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    active.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [picker.selected])
  function browse(event: React.KeyboardEvent<HTMLElement>): void {
    const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
    const index = event.target instanceof HTMLButtonElement ? buttons.indexOf(event.target) : -1
    const keys: Partial<Record<string, number>> = {
      ArrowDown: index + 1,
      ArrowRight: index + 1,
      ArrowUp: index - 1,
      ArrowLeft: index - 1,
      Home: 0,
      End: buttons.length - 1
    }
    const next = keys[event.key]
    if (index === -1 || next === undefined) {
      return
    }
    event.preventDefault()
    const button = buttons[(next + buttons.length) % buttons.length]
    button.focus()
    button.click()
  }
  return (
    <nav
      aria-label={t('accounts.picker.providers', 'Providers')}
      onKeyDown={browse}
      className="scrollbar-sleek flex shrink-0 gap-1 overflow-auto border-b p-1.5 @min-[472px]/picker:w-[104px] @min-[472px]/picker:flex-col @min-[472px]/picker:border-r @min-[472px]/picker:border-b-0 @min-[472px]/picker:p-2"
    >
      {[true, false].map((managed) => {
        const rows = providers.filter((p) => supportsAccounts(p.provider) === managed)
        if (!rows.length) {
          return null
        }
        const style: React.CSSProperties & { '--count': number } = { '--count': rows.length }
        const label = managed
          ? display === 'used'
            ? t('auto.components.status.bar.usageUnitLabel.used', 'Used')
            : t('auto.components.status.bar.usageUnitLabel.remaining', 'Remaining')
          : t('accounts.picker.usageOnly', 'Usage only')
        return (
          <div
            role="group"
            aria-label={label}
            key={label}
            style={style}
            className="flex-[var(--count)_1_0%] not-first:border-l not-first:pl-1 @min-[472px]/picker:flex-none @min-[472px]/picker:not-first:border-t @min-[472px]/picker:not-first:border-l-0 @min-[472px]/picker:not-first:pl-0"
          >
            <div className="flex h-5 items-center justify-center text-2xs font-medium text-muted-foreground @min-[472px]/picker:h-7 @min-[472px]/picker:justify-start @min-[472px]/picker:px-2 @min-[472px]/picker:text-xs">
              {label}
            </div>
            <div className="flex @min-[472px]/picker:flex-col">
              {rows.map((p) => {
                const current = picker.selected === p.provider
                const stale = p.status === 'error'
                const section = stale ? null : getUsageHeadlineSection(p, t)
                const used = section?.window.usedPercent
                const amount =
                  used !== undefined
                    ? formatBareUsagePercentage(used, display, t)
                    : stale
                      ? '—'
                      : formatBalanceOnlyLabel(p, t) ||
                        (p.apiSpend ? formatApiSpend(p.apiSpend, locale).amount : '—')
                const title = [
                  getUsageRowProviderName(p),
                  section ? shortUsageLabel(p, section, false, t) : undefined,
                  used === undefined ? amount : formatUsagePercentageLabel(used, display, t)
                ]
                  .filter(Boolean)
                  .join(' · ')
                return (
                  <Tooltip key={p.provider}>
                    <TooltipTrigger asChild>
                      <Button
                        variant={current ? 'secondary' : 'ghost-inset'}
                        size="inline"
                        ref={current ? active : undefined}
                        data-provider={p.provider}
                        data-current={current}
                        aria-pressed={current}
                        aria-label={title}
                        tabIndex={current ? 0 : -1}
                        onMouseDown={(e) => {
                          if (document.activeElement instanceof HTMLInputElement) {
                            e.preventDefault()
                          }
                        }}
                        onClick={() => onProviderChange(p.provider)}
                        className="h-11 min-w-12 flex-1 @min-[472px]/picker:h-[34px] @min-[472px]/picker:w-full @min-[472px]/picker:flex-none"
                      >
                        <span className="flex w-full flex-col gap-1 items-center text-xs tabular-nums [&_svg]:size-[18px]! @min-[472px]/picker:flex-row @min-[472px]/picker:justify-between @min-[472px]/picker:px-2 @min-[472px]/picker:text-[13px]">
                          <ProviderIcon provider={p.provider} size={18} />
                          <span
                            className={cn(
                              'max-w-full truncate',
                              used !== undefined &&
                                getUsageHealthTone(used) !== 'healthy' &&
                                'text-status-warning-foreground',
                              amount === '—' && 'text-muted-foreground'
                            )}
                          >
                            {amount}
                          </span>
                        </span>
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top" sideOffset={4}>
                      {title}
                    </TooltipContent>
                  </Tooltip>
                )
              })}
            </div>
          </div>
        )
      })}
    </nav>
  )
}
