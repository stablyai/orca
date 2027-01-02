import type React from 'react'
import { RefreshCw } from 'lucide-react'
import { PRChecksSummaryLineLoading } from '@/components/github/pr-check-tab-loading'
import { DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { SpinnerFrame } from '@/components/ui/LoadingSpinner'
import type { Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

/** A plain function: the caller translates while it renders. */
export function buildChecksRerunMenu({
  failedChecksCount,
  rerunning,
  rerunAllLabel,
  onRerun,
  t
}: {
  failedChecksCount: number
  rerunning: boolean
  rerunAllLabel: string
  onRerun: (failedOnly: boolean) => void
  t: Translate
}): React.JSX.Element {
  return (
    <DropdownMenuContent align="end" className="w-44">
      <DropdownMenuItem
        disabled={failedChecksCount === 0 || rerunning}
        onSelect={() => onRerun(true)}
      >
        <RefreshCw className="size-4" />
        {t('checks.rerunUnsuccessful', 'Rerun unsuccessful')}
      </DropdownMenuItem>
      <DropdownMenuItem disabled={rerunning} onSelect={() => onRerun(false)}>
        <RefreshCw className="size-4" />
        {rerunAllLabel}
      </DropdownMenuItem>
    </DropdownMenuContent>
  )
}

/** The buttons below the header; a compact header already holds Rerun itself. */
export function buildSecondaryChecksActions(
  variant: 'compact' | 'page',
  fixBrokenChecksAction: React.JSX.Element | null,
  rerunAction: React.JSX.Element | null
): React.JSX.Element | null {
  if (variant === 'compact' ? !fixBrokenChecksAction : !fixBrokenChecksAction && !rerunAction) {
    return null
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
      {fixBrokenChecksAction}
      {variant === 'page' ? rerunAction : null}
    </div>
  )
}

export type PRChecksCompactHeaderProps = {
  SummaryIcon: React.ComponentType<{ className?: string }>
  summaryColor: string
  summaryLabel: string
  counts: { pending: number; failing: number }
  showSummary?: boolean
  /** Cold read: hold the summary line's slot with a bar so the header keeps its loaded height. */
  summaryLoading?: boolean
  listLength: number
  refreshAction: React.JSX.Element
  rerunAction: React.JSX.Element | null
  secondaryActions: React.JSX.Element | null
}

/** What both checks headers share; the caller gives the title and sizes its own buttons. */
export function PRChecksCompactHeader({
  title,
  SummaryIcon,
  summaryColor,
  summaryLabel,
  counts,
  listLength,
  showSummary = false,
  summaryLoading = false,
  refreshAction,
  rerunAction,
  secondaryActions
}: PRChecksCompactHeaderProps & { title: string }): React.JSX.Element {
  return (
    <div className="border-b border-border/50 px-3 py-2">
      <div className="flex min-w-0 flex-wrap items-start gap-2">
        <div className="flex min-w-fit flex-1 items-start gap-2">
          {counts.pending > 0 && counts.failing === 0 ? (
            <SpinnerFrame className="mt-0.5">
              <SummaryIcon className={cn('block size-3.5', summaryColor)} />
            </SpinnerFrame>
          ) : (
            <SummaryIcon className={cn('mt-0.5 size-3.5 shrink-0', summaryColor)} />
          )}
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium leading-5 text-foreground">{title}</div>
            {listLength > 0 || showSummary ? (
              <div className="truncate text-[11px] leading-4 text-muted-foreground">
                {summaryLabel}
              </div>
            ) : summaryLoading ? (
              <PRChecksSummaryLineLoading />
            ) : null}
          </div>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {refreshAction}
          {(listLength > 0 || summaryLoading) && rerunAction}
        </div>
      </div>
      {secondaryActions ? (
        <div className="mt-2 flex min-w-0 justify-end">{secondaryActions}</div>
      ) : null}
    </div>
  )
}
