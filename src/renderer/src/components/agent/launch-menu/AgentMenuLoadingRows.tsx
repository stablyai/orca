import type React from 'react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

const PLACEHOLDER_WIDTHS = ['w-3/5', 'w-1/2', 'w-2/3', 'w-2/5', 'w-3/4', 'w-1/3', 'w-4/5', 'w-1/4']

export function AgentMenuLoadingRows({
  count,
  variant
}: {
  count: number
  variant: 'launch' | 'create'
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {PLACEHOLDER_WIDTHS.slice(0, count).map((width) => (
        <DropdownMenuItem
          key={width}
          variant={variant}
          disabled
          aria-label={t(
            'auto.components.tab.bar.QuickLaunchButton.agentsLoading',
            'Loading agents'
          )}
        >
          <span aria-hidden="true" className="flex h-[1lh] flex-1 items-center">
            <span className={cn('h-2 rounded-full bg-muted', width)} />
          </span>
        </DropdownMenuItem>
      ))}
    </>
  )
}
