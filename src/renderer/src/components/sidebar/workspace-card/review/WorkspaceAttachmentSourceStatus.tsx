import type React from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { getJiraSourceStatusMessage } from '../../../new-workspace/source-search/jira-source-status-message'
import { hasUsableLinearAccess } from '../../../../../../shared/linear/linear-usable-access'
import type { WorkItemSourceSearch } from '../../../new-workspace/source-search/use-work-item-source-search'

export function WorkspaceAttachmentSourceStatus({
  controller,
  taskUrlProvider,
  resolved,
  error,
  onRetry
}: {
  controller: WorkItemSourceSearch
  taskUrlProvider: 'linear' | 'jira' | null
  resolved: boolean
  error: string | null
  onRetry: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const linearUsable = hasUsableLinearAccess(controller.linearStatus)
  // The result list owns credential and generic Linear read messages.
  const linearReadFailed =
    controller.mode === 'linear' && linearUsable && Boolean(controller.linearReadError)
  let message: string | null =
    error ?? t('workspace.links.inlineSearchHint', 'Select a result to attach it.')
  let retry: (() => void) | null = null
  if (!error && taskUrlProvider === 'jira') {
    if (controller.jiraSource.intent) {
      message = getJiraSourceStatusMessage(controller.jiraSource, t)
      if (controller.jiraSource.errorKind) {
        retry = controller.jiraSource.retry
      }
    } else {
      message = t('workspace.links.jiraModeRequired', 'Select Smart or Jira to load this issue.')
      retry = () => controller.setMode('jira')
    }
  } else if (!error && taskUrlProvider === 'linear' && !resolved) {
    if (!controller.linearUrlIntentOwnsInput) {
      message = t(
        'workspace.links.linearModeRequired',
        'Select Smart or Linear to load this issue.'
      )
      retry = () => controller.setMode('linear')
    } else if (!controller.linearStatusChecked) {
      message = t('workspace.links.loadingLinear', 'Loading Linear issue…')
    } else if (!linearUsable) {
      message = t(
        'workspace.links.linearConnectRequired',
        'Connect Linear in Settings to link this issue.'
      )
      retry = onRetry
    } else if (linearReadFailed) {
      retry = onRetry
    } else if (controller.unresolvedLinearUrlIntent || controller.linearLoading) {
      message = t('workspace.links.loadingLinear', 'Loading Linear issue…')
    } else {
      message = t(
        'workspace.links.linearReadFailed',
        'Couldn’t load this Linear issue. Check the URL and connected workspace.'
      )
      retry = onRetry
    }
  }
  // Retain row layout so the sibling Reference type button cannot shift.
  if (!error && linearReadFailed && taskUrlProvider !== 'jira') {
    message = null
  }
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground"
    >
      {message ? <span>{message}</span> : null}
      {retry ? (
        <Button
          type="button"
          variant="link"
          size="xs"
          disabled={controller.disabled}
          onClick={retry}
        >
          {t('workspace.links.retrySource', 'Retry')}
        </Button>
      ) : null}
    </div>
  )
}
