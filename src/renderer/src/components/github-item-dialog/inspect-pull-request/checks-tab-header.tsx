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
        {buildChecksRerunMenu({
          failedChecksCount: failedChecksLength,
          rerunning,
          rerunAllLabel: t('auto.components.GitHubItemDialog.71c11aff84', 'Rerun all checks'),
          onRerun,
          t
        })}
      </DropdownMenu>
    ) : null
  const secondaryActions = buildSecondaryChecksActions(variant, fixBrokenChecksAction, rerunAction)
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
  rerunAction,
  ...header
}: PRChecksCompactHeaderProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <PRChecksCompactHeader
      {...header}
      title={t('auto.components.GitHubItemDialog.4bd1f5b055', 'Checks')}
      rerunAction={
        <div className="[&_button]:h-7 [&_button]:px-2 [&_button]:text-[11px]">{rerunAction}</div>
      }
    />
  )
}
