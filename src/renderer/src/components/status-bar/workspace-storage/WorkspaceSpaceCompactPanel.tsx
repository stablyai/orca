import { useCallback } from 'react'
import { HardDrive, Loader2 } from 'lucide-react'
import { useAppStore } from '../../../store/index'
import { Button } from '../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import {
  getWorkspaceSpaceProgressLabel,
  getWorkspaceSpaceScanningFallbackLabel,
  getWorkspaceSpaceScanTimeLabel
} from './workspace-space-format'
import { formatBytes } from '../../../../../shared/text/format-bytes'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'

export function WorkspaceSpaceCompactPanel({
  onOpenFullPage
}: {
  onOpenFullPage: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const analysis = useAppStore((state) => state.workspaceSpaceAnalysis)
  const progress = useAppStore((state) => state.workspaceSpaceScanProgress)
  const scanError = useAppStore((state) => state.workspaceSpaceScanError)
  const isScanning = useAppStore((state) => state.workspaceSpaceScanning)
  const refreshWorkspaceSpace = appStoreActions.refreshWorkspaceSpace
  const cancelWorkspaceSpaceScan = appStoreActions.cancelWorkspaceSpaceScan
  const progressLabel = getWorkspaceSpaceProgressLabel(progress, t)

  const scan = useCallback((): void => {
    void refreshWorkspaceSpace().catch(() => {
      /* scanError is stored by the slice */
    })
  }, [refreshWorkspaceSpace])

  const cancelScan = useCallback((): void => {
    void cancelWorkspaceSpaceScan()
  }, [cancelWorkspaceSpaceScan])

  const status = analysis
    ? isScanning
      ? t(
          'auto.components.status.bar.WorkspaceSpaceCompactPanel.3d8d47ce77',
          '{{value0}} · last result kept',
          {
            value0: progressLabel ?? getWorkspaceSpaceScanningFallbackLabel(t)
          }
        )
      : analysis.unavailableWorktreeCount > 0
        ? t(
            'workspaceSpace.compact.linkedAndUnavailable',
            '{{value0}} in linked worktrees · {{value1}} unavailable',
            {
              value0: formatBytes(analysis.reclaimableBytes),
              value1: analysis.unavailableWorktreeCount
            }
          )
        : t(
            'workspaceSpace.compact.linkedAndScannedCount',
            '{{size}} in linked worktrees · {{count}} workspaces',
            {
              size: formatBytes(analysis.reclaimableBytes),
              count: analysis.scannedWorktreeCount,
              defaultValue_one: '{{size}} in linked worktrees · {{count}} workspace'
            }
          )
    : isScanning
      ? (progressLabel ??
        t(
          'auto.components.status.bar.WorkspaceSpaceCompactPanel.39786e3b73',
          'Scanning workspace sizes.'
        ))
      : t(
          'auto.components.status.bar.WorkspaceSpaceCompactPanel.0583c806ac',
          'Workspace disk usage is not scanned.'
        )
  // Why: the row shows a short status so it fits at 320px; the full sentence is in the tooltip.
  // A failed scan reads as one line; Scan is the retry and the full error is in the tooltip.
  const shortStatus = isScanning
    ? (progressLabel ?? getWorkspaceSpaceScanningFallbackLabel(t))
    : scanError
      ? t('workspaceSpace.compact.scanFailed', 'Scan failed')
      : analysis
        ? formatBytes(analysis.reclaimableBytes)
        : t('workspaceSpace.compact.notScanned', 'Not scanned')

  return (
    <div className="flex items-center justify-between gap-2.5 rounded-lg border border-border/80 bg-foreground/[0.035] px-3 py-2.5 dark:bg-foreground/[0.045]">
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="flex size-7 shrink-0 items-center justify-center rounded-md bg-foreground/[0.06] text-foreground dark:bg-foreground/[0.09]">
          <HardDrive className="size-3.5" aria-hidden />
        </div>
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-xs font-medium text-foreground">
              {t('auto.components.status.bar.WorkspaceSpaceCompactPanel.8ff597593d', 'Space')}
            </span>
            <span className="shrink-0 text-3xs font-medium text-muted-foreground">
              {t('auto.components.status.bar.WorkspaceSpaceCompactPanel.c361440dc0', 'Beta')}
            </span>
          </div>
          {/* Why: announce only finished states, in full sentences, never each progress tick. */}
          <span role="status" aria-live="polite" className="sr-only">
            {isScanning ? null : scanError ? (
              <>
                <span>{shortStatus}</span> <span>{scanError}</span>
              </>
            ) : (
              status
            )}
          </span>
          <Tooltip>
            <TooltipTrigger asChild>
              <span
                tabIndex={0}
                className="min-w-0 truncate rounded-sm text-2xs text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {scanError && !isScanning ? shortStatus : status}
              </span>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={6} className="max-w-[260px]">
              {scanError && !isScanning ? (
                <div className="mb-1 break-words">{scanError}</div>
              ) : null}
              <div className={analysis ? 'mb-1' : undefined}>{status}</div>
              {analysis ? (
                <dl className="grid grid-cols-[auto_auto] gap-x-3 tabular-nums">
                  <dt className="opacity-70">
                    {t(
                      'auto.components.status.bar.WorkspaceSpaceCompactPanel.f4d2651498',
                      'Scanned'
                    )}
                  </dt>
                  <dd>{formatBytes(analysis.totalSizeBytes)}</dd>
                  <dt className="opacity-70">{t('workspaceSpace.compact.linked', 'Linked')}</dt>
                  <dd>{formatBytes(analysis.reclaimableBytes)}</dd>
                  <dt className="opacity-70">
                    {t(
                      'auto.components.status.bar.WorkspaceSpaceCompactPanel.a471aa9c24',
                      'Updated'
                    )}
                  </dt>
                  <dd>
                    {getWorkspaceSpaceScanTimeLabel(analysis.scannedAt, undefined, intlLocale)}
                  </dd>
                </dl>
              ) : null}
            </TooltipContent>
          </Tooltip>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button
          variant="secondary-pill"
          size="xs"
          className="h-[22px] text-2xs"
          onClick={isScanning ? cancelScan : scan}
          disabled={progress?.state === 'cancelling'}
        >
          {isScanning ? (
            <>
              <Loader2 className="size-3 animate-spin" aria-hidden />
              {progress?.state === 'cancelling'
                ? t('auto.components.status.bar.WorkspaceSpaceCompactPanel.5691353a21', 'Stopping')
                : t('auto.components.status.bar.WorkspaceSpaceCompactPanel.2af2174d6d', 'Cancel')}
            </>
          ) : analysis ? (
            t('workspaceSpace.compact.rescan', 'Rescan')
          ) : (
            t('auto.components.status.bar.WorkspaceSpaceCompactPanel.0582df6d2e', 'Scan')
          )}
        </Button>
        <Button
          variant={analysis && !isScanning ? 'default' : 'secondary-pill'}
          size="xs"
          className="h-[22px] text-2xs"
          onClick={onOpenFullPage}
        >
          {t('auto.components.status.bar.WorkspaceSpaceCompactPanel.6a5dc3c61a', 'Review')}
        </Button>
      </div>
    </div>
  )
}
