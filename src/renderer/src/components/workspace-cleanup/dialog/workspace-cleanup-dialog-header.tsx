import React from 'react'
import { RefreshCcw, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { useTranslate, type Translate } from '@/i18n/use-translate'

export function formatWorkspaceCleanupScanFreshness(
  scannedAt: number | null | undefined,
  now: number,
  selectionsKept: boolean,
  t: Translate
): string | null {
  if (!scannedAt) {
    return null
  }
  const deltaSeconds = Math.max(0, Math.floor((now - scannedAt) / 1000))
  const freshness =
    deltaSeconds < 10
      ? t('components.workspace.cleanup.review.scannedJustNow', 'Scanned just now')
      : deltaSeconds < 60
        ? t('components.workspace.cleanup.review.scannedSecondsAgo', 'Scanned {{count}}s ago', {
            count: deltaSeconds
          })
        : deltaSeconds < 3600
          ? t('components.workspace.cleanup.review.scannedMinutesAgo', 'Scanned {{count}}m ago', {
              count: Math.floor(deltaSeconds / 60)
            })
          : t('components.workspace.cleanup.review.scannedHoursAgo', 'Scanned {{count}}h ago', {
              count: Math.floor(deltaSeconds / 3600)
            })
  return selectionsKept
    ? t(
        'components.workspace.cleanup.review.scannedWithSelections',
        '{{freshness}} · selections kept',
        { freshness }
      )
    : freshness
}

export function WorkspaceCleanupDialogHeader({
  title,
  freshnessLabel,
  scannedAt,
  now,
  selectionsKept = false,
  loading,
  checking = false,
  leading,
  meta,
  onRefresh,
  closeLabel,
  onClose
}: {
  title: React.ReactNode
  /** Explicit freshness override (used by fixtures); otherwise formatted from `scannedAt` + `now`. */
  freshnessLabel?: string | null
  scannedAt?: number | null
  now?: number
  selectionsKept?: boolean
  loading?: boolean
  /** Git answers are still arriving; the icon spins but a refresh stays available. */
  checking?: boolean
  /** Sits before the title, e.g. the select-all checkbox. */
  leading?: React.ReactNode
  /** Quiet text before the refresh button, e.g. the shown-row count. */
  meta?: React.ReactNode
  /** Omitted on steps that have nothing to refresh. */
  onRefresh?: () => void
  closeLabel?: string
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const resolvedFreshness =
    freshnessLabel !== undefined
      ? freshnessLabel
      : now !== undefined
        ? formatWorkspaceCleanupScanFreshness(scannedAt, now, selectionsKept, t)
        : null
  const refreshText = t('components.workspace.cleanup.review.refresh', 'Refresh')
  const refreshTooltip =
    checking && !loading
      ? t('components.workspace.cleanup.review.checking', 'Checking for changes')
      : null
  const refreshButton = onRefresh ? (
    <Button
      variant="ghost-muted"
      size="toolbar"
      className="relative"
      aria-label={refreshTooltip ?? refreshText}
      onClick={onRefresh}
      disabled={loading}
    >
      <RefreshCcw
        className={cn(
          'size-3.5',
          (loading || checking) && 'animate-spin motion-reduce:animate-none'
        )}
      />
      <span className="hidden @md:inline">{refreshText}</span>
    </Button>
  ) : null

  return (
    <div className={cn('@container px-4 py-3', !leading && 'border-b border-border/60')}>
      <DialogHeader>
        <div className="flex items-center gap-2.5">
          {leading}
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <DialogTitle size="compact" className="min-w-0">
              <span className="block truncate">{title}</span>
            </DialogTitle>
            {!loading && resolvedFreshness ? (
              <span className="truncate text-xs font-normal tabular-nums text-muted-foreground">
                {resolvedFreshness}
              </span>
            ) : null}
            {meta ? (
              <span className="ml-auto text-xs tabular-nums text-muted-foreground">{meta}</span>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {refreshButton && refreshTooltip ? (
              <Tooltip>
                <TooltipTrigger asChild>{refreshButton}</TooltipTrigger>
                <TooltipContent side="bottom" sideOffset={4}>
                  {refreshTooltip}
                </TooltipContent>
              </Tooltip>
            ) : (
              refreshButton
            )}
            <Button
              variant="ghost-muted"
              size="icon-toolbar"
              aria-label={
                closeLabel ??
                t('auto.components.workspace.cleanup.WorkspaceCleanupDialog.191f0bc98e', 'Close')
              }
              onClick={onClose}
            >
              <X className="size-4" />
            </Button>
          </div>
        </div>
      </DialogHeader>
    </div>
  )
}
