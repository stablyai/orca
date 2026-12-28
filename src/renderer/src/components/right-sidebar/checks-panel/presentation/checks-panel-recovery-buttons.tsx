import React from 'react'
import { RefreshCw } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { isMacPlatform } from '../../../terminal-pane/links/terminal-link-open-hints'
import { openChecksPanelHostedReviewUrl } from '../review-actions/checks-panel-hosted-review-click-routing'

export function ChecksPanelOpenReviewButton({
  url,
  worktreeId,
  disabled
}: {
  url: string
  worktreeId: string | null
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Button
      size="sidebar-action"
      variant="outline"
      disabled={disabled}
      onClick={(event) =>
        openChecksPanelHostedReviewUrl({ url, event, isMac: isMacPlatform(), worktreeId })
      }
    >
      {t('auto.components.right.sidebar.ChecksPanel.review.open_review', 'Open Review')}
    </Button>
  )
}

export function ChecksPanelRetryButton({
  refreshing,
  labelIsRefresh,
  disabled,
  onRetry
}: {
  refreshing: boolean
  labelIsRefresh: boolean
  disabled: boolean
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Button
      size="sidebar-action"
      variant="ghost-muted"
      disabled={disabled}
      aria-busy={refreshing || undefined}
      onClick={() => onRetry()}
    >
      <RefreshCw className={cn(refreshing && 'animate-spin')} aria-hidden="true" />
      {labelIsRefresh
        ? t('auto.components.right.sidebar.ChecksPanel.7f4489f370', 'Refresh')
        : t('auto.components.right.sidebar.ChecksPanel.review.retry', 'Retry')}
    </Button>
  )
}
