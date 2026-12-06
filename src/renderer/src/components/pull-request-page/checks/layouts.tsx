import type { ProviderCheckSummary } from '../../../../../shared/github/pull-requests/pull-request-types'
import { PRCheckEmptyDetails } from '@/components/github/pr-check-empty-details'
import { PRChecksTabLoading } from '@/components/github/pr-check-tab-loading'
import React from 'react'
import { cn } from '@/lib/class-names'
import { SpinnerFrame } from '@/components/ui/LoadingSpinner'
import { CHECK_COLOR } from '@/components/right-sidebar/checks-panel/presentation/check-presentation'
import { getCheckCountChips, type getCheckCounts } from '@/components/github/pr-check-counts'
import { getCheckDetailsKey } from '@/components/github/pr-check-presentation'
import type { PRCheckDetail } from '../../../../../shared/github/checks/check-types'
import { useTranslate } from '@/i18n/use-translate'

export function ChecksTabLayouts({
  owner,
  summaryPending,
  loading,
  listLength,
  variant,
  compactHeader,
  actions,
  SummaryIcon,
  summaryColor,
  summaryLabel,
  counts,
  sorted,
  renderCheckRow,
  fixChecksAgentDialog,
  needsLocalRepo
}: {
  owner?: { checksSummary?: ProviderCheckSummary }
  summaryPending: boolean
  loading: boolean
  listLength: number
  variant: 'compact' | 'page'
  compactHeader: React.JSX.Element
  actions: React.JSX.Element
  SummaryIcon: React.ComponentType<{ className?: string }>
  summaryColor: string
  summaryLabel: string
  counts: ReturnType<typeof getCheckCounts>
  sorted: PRCheckDetail[]
  renderCheckRow: (check: PRCheckDetail) => React.JSX.Element
  fixChecksAgentDialog: React.JSX.Element
  needsLocalRepo: boolean
}): React.JSX.Element {
  const t = useTranslate()
  if (loading && listLength === 0) {
    return (
      <>
        <PRChecksTabLoading variant={variant} compactHeader={compactHeader} actions={actions} />
        {/* Why: a Fix checks launch can need its setup dialog while a refresh shows no rows. */}
        {fixChecksAgentDialog}
      </>
    )
  }
  if (listLength === 0) {
    return (
      <>
        <PRCheckEmptyDetails
          owner={owner}
          variant={variant}
          compactHeader={compactHeader}
          actions={actions}
          SummaryIcon={SummaryIcon}
          summaryColor={summaryColor}
          summaryLabel={summaryLabel}
          needsLocalRepo={needsLocalRepo}
        />
        {fixChecksAgentDialog}
      </>
    )
  }
  if (variant === 'page') {
    const countChips = getCheckCountChips(counts, t)
    return (
      <>
        <div className="flex flex-col gap-3 px-6 py-3">
          <div className="flex min-w-0 items-center gap-3">
            {summaryPending ? (
              <SpinnerFrame>
                <SummaryIcon className={cn('block size-4', summaryColor)} />
              </SpinnerFrame>
            ) : (
              <SummaryIcon className={cn('size-4 shrink-0', summaryColor)} />
            )}
            <div className="flex min-w-0 flex-1 items-center gap-2 whitespace-nowrap">
              <span className="min-w-0 truncate text-[13px] font-medium text-foreground">
                {summaryLabel}
              </span>
              {/* Why: at narrow widths the counts repeat the summary, so they drop instead of wrapping. */}
              {countChips.length > 1 && (
                <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground @max-lg:hidden">
                  {countChips.map((chip, i) => (
                    <React.Fragment key={chip.tone}>
                      {i > 0 && <span className="opacity-40">·</span>}
                      <span className={CHECK_COLOR[chip.tone]}>{chip.label}</span>
                    </React.Fragment>
                  ))}
                </span>
              )}
            </div>
            <div className="shrink-0">{actions}</div>
          </div>
          <div className="overflow-hidden rounded-lg border border-border/50 bg-card shadow-xs">
            {sorted.map((check, index) => (
              <div
                key={getCheckDetailsKey(check)}
                className={cn(index > 0 && 'border-t border-border/40')}
              >
                {renderCheckRow(check)}
              </div>
            ))}
          </div>
        </div>
        {fixChecksAgentDialog}
      </>
    )
  }
  return (
    <>
      {compactHeader}
      <div className="max-h-[280px] overflow-y-auto p-1 scrollbar-sleek">
        {sorted.map(renderCheckRow)}
      </div>
      {fixChecksAgentDialog}
    </>
  )
}
