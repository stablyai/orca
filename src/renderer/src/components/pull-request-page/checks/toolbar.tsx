import React from 'react'
import { ChevronDown, LoaderCircle, RefreshCw, Wrench } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/class-names'
import {
  buildChecksRerunMenu,
  buildSecondaryChecksActions,
  PRChecksCompactHeader,
  type PRChecksCompactHeaderProps
} from '@/components/github/pr-checks-toolbar-parts'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'

export function buildChecksToolbar(
  {
    variant,
    canUseChecksRepoContext,
    refreshing,
    rerunning,
    fixingChecks,
    canFixBrokenChecks,
    failedChecksCount,
    listLength,
    holdRerunSlot = false,
    onRefresh,
    onFix,
    onRerun
  }: {
    variant: 'compact' | 'page'
    canUseChecksRepoContext: boolean
    refreshing: boolean
    rerunning: boolean
    fixingChecks: boolean
    canFixBrokenChecks: boolean
    failedChecksCount: number
    listLength: number
    /** Cold read: keep the (disabled) Rerun button in place so the refresh button doesn't move. */
    holdRerunSlot?: boolean
    onRefresh: () => void
    onFix: () => void
    onRerun: (failedOnly: boolean) => void
  },
  t: Translate = translate
): {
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
          size="icon-toolbar"
          className="shrink-0"
          disabled={!canUseChecksRepoContext || refreshing}
          onClick={onRefresh}
          aria-label={t('auto.components.PullRequestPage.5d0f42766d', 'Refresh checks')}
        >
          <RefreshCw className={cn('size-3.5', refreshing && 'animate-spin')} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {t('auto.components.PullRequestPage.5d0f42766d', 'Refresh checks')}
      </TooltipContent>
    </Tooltip>
  )
  const fixBrokenChecksAction =
    failedChecksCount > 0 || fixingChecks ? (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="toolbar"
            disabled={!canFixBrokenChecks || fixingChecks}
            onClick={onFix}
          >
            {fixingChecks ? (
              <LoaderCircle className="size-3.5 animate-spin" />
            ) : (
              <Wrench className="size-3.5" />
            )}
            {t('auto.components.PullRequestPage.c808db1dd1', 'Fix checks')}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {t(
            'auto.components.PullRequestPage.0fa8b8faec',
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
            size="toolbar"
            disabled={!canUseChecksRepoContext || rerunning || listLength === 0}
          >
            {rerunning ? (
              <LoaderCircle className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw className="size-3.5" />
            )}
            {t('auto.components.PullRequestPage.522d9353e1', 'Rerun')}
            <ChevronDown className="size-3 opacity-60" />
          </Button>
        </DropdownMenuTrigger>
        {buildChecksRerunMenu({
          failedChecksCount,
          rerunning,
          rerunAllLabel: t('auto.components.PullRequestPage.54cddd1858', 'Rerun all checks'),
          onRerun,
          t
        })}
      </DropdownMenu>
    ) : null
  const secondaryActions = buildSecondaryChecksActions(variant, fixBrokenChecksAction, rerunAction)
  const actions = (
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
      {refreshAction}
      {/* Why: on the page the status bar carries Fix checks; a second copy here would compete with it. */}
      {variant === 'page' ? null : fixBrokenChecksAction}
      {rerunAction}
    </div>
  )
  return { refreshAction, fixBrokenChecksAction, rerunAction, secondaryActions, actions }
}

export function ChecksCompactHeader(props: PRChecksCompactHeaderProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <PRChecksCompactHeader
      {...props}
      title={t('auto.components.PullRequestPage.94d95cf1f7', 'Checks')}
    />
  )
}
