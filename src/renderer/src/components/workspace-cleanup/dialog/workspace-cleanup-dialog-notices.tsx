import React from 'react'
import { AlertTriangle, Loader2 } from 'lucide-react'
import { Collapse } from '@/components/ui/collapse'
import { useTranslate } from '@/i18n/use-translate'
import type { WorkspaceCleanupScanProgress } from '../../../../../shared/workspace-cleanup/workspace-cleanup'

export function WorkspaceCleanupInitialScanBanner({
  progress
}: {
  progress: WorkspaceCleanupScanProgress | null
}): React.JSX.Element {
  const t = useTranslate()
  const title =
    progress && progress.totalWorktreeCount > 0
      ? t(
          'components.workspace.cleanup.scan.progress',
          'Scanning workspaces ({{value0}}/{{value1}})',
          {
            value0: progress.scannedWorktreeCount,
            value1: progress.totalWorktreeCount
          }
        )
      : t(
          'auto.components.workspace.cleanup.WorkspaceCleanupDialog.7eee951968',
          'Scanning workspaces'
        )

  return (
    <div className="flex items-start gap-2 border-b border-border bg-muted/25 px-4 py-3">
      <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin text-muted-foreground" />
      <div className="min-w-0">
        <div className="text-xs font-medium text-foreground">{title}</div>
        <div className="mt-0.5 text-xs text-muted-foreground">
          {t(
            'auto.components.workspace.cleanup.WorkspaceCleanupDialog.47123d0108',
            'Collecting workspace information. You can close this and come back.'
          )}
        </div>
      </div>
    </div>
  )
}

export function WorkspaceCleanupNotice({
  tone = 'muted',
  message
}: {
  tone?: 'muted' | 'destructive'
  message: string
}): React.JSX.Element {
  if (tone === 'destructive') {
    return (
      <div className="border-b border-destructive/30 bg-destructive/10 px-4 py-2 text-xs text-destructive">
        {message}
      </div>
    )
  }
  return (
    <div className="flex items-start gap-2 border-b border-border bg-muted/25 px-4 py-2 text-xs text-muted-foreground">
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
      <span>{message}</span>
    </div>
  )
}

export function WorkspaceCleanupDialogBanners({
  initialLoading,
  progress,
  error,
  scanNoticeMessage
}: {
  initialLoading: boolean
  progress: WorkspaceCleanupScanProgress | null
  error: string | null
  scanNoticeMessage: string | null
}): React.JSX.Element {
  return (
    <>
      <Collapse open={initialLoading} className="shrink-0">
        <WorkspaceCleanupInitialScanBanner progress={progress} />
      </Collapse>
      <Collapse open={Boolean(error)} className="shrink-0">
        {error ? <WorkspaceCleanupNotice tone="destructive" message={error} /> : null}
      </Collapse>
      <Collapse open={!error && Boolean(scanNoticeMessage)} className="shrink-0">
        {!error && scanNoticeMessage ? (
          <WorkspaceCleanupNotice message={scanNoticeMessage} />
        ) : null}
      </Collapse>
    </>
  )
}

export function WorkspaceCleanupSkeletonRows(): React.JSX.Element {
  return (
    <div className="px-2">
      {[0, 1, 2].map((index) => (
        <div key={index} className="flex h-10 items-center px-2">
          <div className="h-5 w-full animate-pulse rounded-md bg-muted/50" />
        </div>
      ))}
    </div>
  )
}
