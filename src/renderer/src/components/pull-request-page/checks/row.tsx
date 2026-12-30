import React from 'react'
import { ChevronDown, CircleDashed } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { Collapse } from '@/components/ui/collapse'
import { SpinnerFrame } from '@/components/ui/LoadingSpinner'
import {
  CHECK_COLOR,
  CHECK_ICON
} from '@/components/right-sidebar/checks-panel/presentation/check-presentation'
import { getCheckConclusion } from '@/components/github/pr-check-counts'
import { getCheckDetailsKey, getCheckStatusLabel } from '@/components/github/pr-check-presentation'
import type { CheckDetailsLoadState } from '@/components/github/github-checks-tab-state'
import type { PRCheckDetail } from '../../../../../shared/github/checks/check-types'
import { CheckDetailsPanel } from './details'
import { useTranslate } from '@/i18n/use-translate'

export function CheckRow({
  check,
  variant,
  expanded,
  detailsState,
  onToggle,
  onRetryDetails
}: {
  check: PRCheckDetail
  variant: 'compact' | 'page'
  expanded: boolean
  detailsState: CheckDetailsLoadState | undefined
  onToggle: (check: PRCheckDetail) => void
  onRetryDetails: (check: PRCheckDetail, key: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const conclusion = getCheckConclusion(check)
  const Icon = CHECK_ICON[conclusion] ?? CircleDashed
  const color = CHECK_COLOR[conclusion] ?? 'text-muted-foreground'
  const statusLabel = getCheckStatusLabel(check, t)
  const key = getCheckDetailsKey(check)
  return (
    <div key={key} className="min-w-0">
      <button
        type="button"
        onClick={() => onToggle(check)}
        aria-expanded={expanded}
        className={cn(
          'flex w-full min-w-0 items-center gap-2 rounded-md text-left transition',
          variant === 'page' ? 'px-3 py-2.5 hover:bg-accent/60' : 'px-2 py-1.5 hover:bg-muted/40'
        )}
      >
        {conclusion === 'pending' ? (
          <SpinnerFrame>
            <Icon className={cn('block size-3.5', color)} />
          </SpinnerFrame>
        ) : (
          <Icon className={cn('size-3.5 shrink-0', color)} />
        )}
        <span className="min-w-0 flex-1 truncate text-[12px] text-foreground">{check.name}</span>
        <span className="shrink-0 text-[11px] text-muted-foreground">{statusLabel}</span>
        <ChevronDown
          className={cn(
            'size-3 shrink-0 text-muted-foreground transition-transform',
            !expanded && '-rotate-90'
          )}
        />
      </button>
      <Collapse open={expanded}>
        <CheckDetailsPanel check={check} state={detailsState} onRetry={onRetryDetails} />
      </Collapse>
    </div>
  )
}
