import React from 'react'
import { ChevronDown, LoaderCircle, RefreshCw, Wrench } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/class-names'
import { PRChecksSummaryLineLoading } from '@/components/github/pr-check-tab-loading'
import { SpinnerFrame } from '@/components/ui/LoadingSpinner'
import { useTranslate, type Translate } from '@/i18n/use-translate'

export function ChecksTabActions({
  variant,
  canUseChecksRepoContext,
  refreshing,
  rerunning,
  fixingChecks,
  canFixBrokenChecks,
  failedChecksLength,
  listLength,
  holdRerunSlot = false,
  onRefresh,
  onRerun,
  onFix,
  t
}: {
  variant: 'compact' | 'page'
  canUseChecksRepoContext: boolean
  refreshing: boolean
  rerunning: boolean
  fixingChecks: boolean
  canFixBrokenChecks: boolean
  failedChecksLength: number
  listLength: number
  /** Cold read: keep the (disabled) Rerun button in place so the refresh button doesn't move. */
  holdRerunSlot?: boolean
  onRefresh: () => void
  onRerun: (failedOnly: boolean) => void
  onFix: () => void
  /** The caller's render translator; this runs as a plain function, not a component. */
  t: Translate
}): {
  refreshAction: React.JSX.Element
  fixBrokenChecksAction: React.JSX.Element | null
  rerunAction: React.JSX.Element | null
  secondaryActions: React.JSX.Element | null
  actions: React.JSX.Element
} {
  const refreshAction = (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="size-7 shrink-0"
          disabled={!canUseChecksRepoContext || refreshing}
          onClick={() => void onRefresh()}
          aria-label={t('auto.components.GitHubItemDialog.9a1004fc76', 'Refresh checks')}
        >
          <RefreshCw className={cn('size-3.5', refreshing && 'animate-spin')} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {t('auto.components.GitHubItemDialog.9a1004fc76', 'Refresh checks')}
      </TooltipContent>
    </Tooltip>
  )
  const fixBrokenChecksAction =
    failedChecksLength > 0 || fixingChecks ? (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="h-7 gap-1 px-2 text-[11px]"
            disabled={!canFixBrokenChecks || fixingChecks}
            onClick={() => void onFix()}
          >
            {fixingChecks ? (
              <LoaderCircle className="size-3 animate-spin" />
            ) : (
              <Wrench className="size-3" />
            )}
            {variant === 'compact'
              ? t('auto.components.GitHubItemDialog.9157d48ddb', 'Fix checks')
              : t('auto.components.GitHubItemDialog.2511f44bb7', 'Fix broken checks')}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {t(
            'auto.components.GitHubItemDialog.f4b1292569',
            'Start the default AI agent on these checks'
          )}
        </TooltipContent>
      </Tooltip>
    ) : null
  const rerunAction =
    listLength > 0 || rerunning || holdRerunSlot ? (
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="xs"
            className="h-7 gap-1 px-2 text-[11px]"
            disabled={!canUseChecksRepoContext || rerunning || listLength === 0}
          >
            {rerunning ? (
              <LoaderCircle className="size-3 animate-spin" />
            ) : (
              <RefreshCw className="size-3" />
            )}
            {t('auto.components.GitHubItemDialog.1b56e28faa', 'Rerun')}
            <ChevronDown className="size-3 opacity-60" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          <DropdownMenuItem
            disabled={failedChecksLength === 0 || rerunning}
            onSelect={() => void onRerun(true)}
          >
            <RefreshCw className="size-4" />
            {t('checks.rerunUnsuccessful', 'Rerun unsuccessful')}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={rerunning} onSelect={() => void onRerun(false)}>
            <RefreshCw className="size-4" />
            {t('auto.components.GitHubItemDialog.71c11aff84', 'Rerun all checks')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    ) : null
  const secondaryActions =
    variant === 'compact' && !fixBrokenChecksAction ? null : fixBrokenChecksAction ||
      rerunAction ? (
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
        {fixBrokenChecksAction}
        {variant === 'page' ? rerunAction : null}
      </div>
    ) : null
  const actions = (
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
      {refreshAction}
      {fixBrokenChecksAction}
      {rerunAction}
    </div>
  )
  return { refreshAction, fixBrokenChecksAction, rerunAction, secondaryActions, actions }
}

export function ChecksTabCompactHeader({
  SummaryIcon,
  summaryColor,
  counts,
  summaryLabel,
  listLength,
  showSummary = false,
  summaryLoading = false,
  refreshAction,
  rerunAction,
  secondaryActions
}: {
  SummaryIcon: React.ComponentType<{ className?: string }>
  summaryColor: string
  counts: { failing: number; pending: number }
  summaryLabel: string
  showSummary?: boolean
  /** Cold read: hold the summary line's slot with a bar so the header keeps its loaded height. */
  summaryLoading?: boolean
  listLength: number
  refreshAction: React.JSX.Element
  rerunAction: React.JSX.Element | null
  secondaryActions: React.JSX.Element | null
}): React.JSX.Element {
  const t = useTranslate()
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
            <div className="text-[13px] font-medium leading-5 text-foreground">
              {t('auto.components.GitHubItemDialog.4bd1f5b055', 'Checks')}
            </div>
            {listLength > 0 || showSummary ? (
              <div className="w-0 min-w-full truncate text-[11px] leading-4 text-muted-foreground">
                {summaryLabel}
              </div>
            ) : summaryLoading ? (
              <PRChecksSummaryLineLoading />
            ) : null}
          </div>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {refreshAction}
          {(listLength > 0 || summaryLoading) && (
            <div className="[&_button]:h-7 [&_button]:px-2 [&_button]:text-[11px]">
              {rerunAction}
            </div>
          )}
        </div>
      </div>
      {secondaryActions ? (
        <div className="mt-2 flex min-w-0 justify-end">{secondaryActions}</div>
      ) : null}
    </div>
  )
}
