import React from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { UsageIndicatorMenu } from './UsageIndicatorMenu'
import { UsageRing } from './UsageRing'
import { useUsageIndicatorProviders } from './use-usage-indicator-providers'

/** Every shown provider's ring at full size; a strip with more than fits scrolls instead of shrinking them. */
export function UsageRingStrip({
  orientation,
  className
}: {
  orientation: 'vertical' | 'horizontal'
  className?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const state = useUsageIndicatorProviders()
  if (state.readings.length === 0) {
    return null
  }
  const vertical = orientation === 'vertical'
  return (
    <div
      role="group"
      aria-label={t('usageIndicators.rings.label', 'Agent usage')}
      data-usage-ring-strip={orientation}
      className={cn(
        'flex min-h-0 min-w-0 items-center',
        vertical
          ? 'scrollbar-sleek flex-col gap-2 overflow-y-auto py-1'
          : 'scrollbar-none flex-row gap-2.5 overflow-x-auto px-3 py-1',
        className
      )}
    >
      {state.readings.map((reading) => (
        <UsageIndicatorMenu
          key={reading.provider}
          side={vertical ? 'right' : 'top'}
          align={vertical ? 'end' : 'start'}
        >
          <UsageRing reading={reading} state={state} />
        </UsageIndicatorMenu>
      ))}
    </div>
  )
}
