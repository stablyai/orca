import { RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import type { PRCheckDetail, PRCheckRunDetails } from '#shared/github/checks/check-types'
import { SourceControlFixSplitButton } from '@/components/right-sidebar/source-control/panel/source-control-fix-split-button'
import { getIntlLocale } from '@/i18n/i18n'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { useCheckRunDetailsFixWithAI } from '../actions/check-run-details-fix-with-ai'
import { getCheckStatusLabel, type CheckStatusLike } from './check-run-status-label'

function formatCheckTimestamp(
  value: string | null | undefined,
  intlLocale: string = getIntlLocale()
): string | null {
  if (!value) {
    return null
  }
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) {
    return value
  }
  return parsed.toLocaleString(intlLocale, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  })
}

/** The check's name, its Fix with AI and Refresh buttons, and its status, times and ids. */
export function CheckRunDetailsHeader({
  check,
  details,
  statusCheck,
  loading,
  showProgress,
  aiFix,
  worktreeId,
  onRefresh
}: {
  check: PRCheckDetail
  details: PRCheckRunDetails | null
  statusCheck: CheckStatusLike
  loading: boolean
  /** The refresh has run long enough to show a spinner. */
  showProgress: boolean
  aiFix: ReturnType<typeof useCheckRunDetailsFixWithAI>
  worktreeId: string | null
  onRefresh?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const {
    canFixWithAI,
    disabledReason,
    isFixing,
    fixPrompt,
    repoId,
    connectionId,
    launchPlatform,
    savedAgentId,
    savedCommandInputTemplate,
    savedAgentArgs,
    saveLaunchActionDefault,
    openSourceControlAiSettings,
    fixWithAI
  } = aiFix
  const startedAt = formatCheckTimestamp(details?.startedAt, intlLocale)
  const completedAt = formatCheckTimestamp(details?.completedAt, intlLocale)

  return (
    <div className="border-b border-border px-5 py-4">
      <div className="flex min-w-0 items-center gap-3">
        <h1 className="min-w-0 flex-1 truncate text-base font-medium text-foreground">
          {check.name}
        </h1>
        <div className="flex shrink-0 items-center gap-2">
          {canFixWithAI && (
            <SourceControlFixSplitButton
              label={t('auto.components.editor.CheckRunDetailsPanel.834cb3f23d', 'Fix with AI')}
              actionId="fixChecks"
              dialogTitle={t(
                'auto.components.editor.CheckRunDetailsPanel.834cb3f23d',
                'Fix with AI'
              )}
              dialogDescription={t(
                'auto.components.editor.CheckRunDetailsPanel.c8f1a2d4e7',
                'Choose the agent and edit the full command input before launch.'
              )}
              launchSource="task_page"
              contextUnavailableLabel={t(
                'auto.components.editor.CheckRunDetailsPanel.b3e7f9a1c2',
                'Check fix context unavailable'
              )}
              primaryTitle={t(
                'auto.components.editor.CheckRunDetailsPanel.d5a8c2f1b9',
                'Start the default AI agent to fix this check'
              )}
              primaryAriaLabel={t(
                'auto.components.editor.CheckRunDetailsPanel.834cb3f23d',
                'Fix with AI'
              )}
              chevronTitle={t(
                'auto.components.editor.CheckRunDetailsPanel.e2b4d7c8a1',
                'Choose an agent for this check'
              )}
              chevronAriaLabel={t(
                'auto.components.editor.CheckRunDetailsPanel.f1c9e3a6d4',
                'Choose agent to fix check'
              )}
              worktreeId={worktreeId}
              groupId={worktreeId}
              connectionId={connectionId}
              repoId={repoId}
              launchPlatform={launchPlatform}
              prompt={fixPrompt}
              isLaunching={loading || isFixing}
              disabledReason={disabledReason}
              variant="default"
              size="sm"
              iconClassName="size-3.5"
              primaryClassName="rounded-r-none font-medium"
              chevronClassName="rounded-l-none border-l border-primary-foreground/20 px-2"
              savedAgentId={savedAgentId}
              savedCommandInputTemplate={savedCommandInputTemplate}
              savedAgentArgs={savedAgentArgs}
              onSaveAgentDefault={saveLaunchActionDefault}
              onOpenSettings={openSourceControlAiSettings}
              onFixWithDefaultAgent={fixWithAI}
              onPromptDelivered={() =>
                toast.success(
                  t(
                    'auto.components.editor.check.run.details.fix.with.ai.2ef90c9819',
                    'Started an AI agent for this check.'
                  )
                )
              }
            />
          )}
          {onRefresh && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0"
              disabled={loading}
              aria-busy={loading}
              onClick={onRefresh}
            >
              <span className="flex size-3.5 items-center justify-center">
                {showProgress ? (
                  <LoadingSpinner className="size-3.5" />
                ) : (
                  <RefreshCw className="size-3.5" />
                )}
              </span>
              {t('auto.components.editor.CheckRunDetailsPanel.b7f5e2c91a', 'Refresh')}
            </Button>
          )}
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>
          {t('auto.components.editor.CheckRunDetailsPanel.a54ae21c6f', 'Status:')}{' '}
          {getCheckStatusLabel(statusCheck, t)}
        </span>
        {startedAt && (
          <span>
            {t('auto.components.editor.CheckRunDetailsPanel.fd46a70f1a', 'Started')} {startedAt}
          </span>
        )}
        {completedAt && (
          <span>
            {t('auto.components.editor.CheckRunDetailsPanel.00e1c1658a', 'Completed')} {completedAt}
          </span>
        )}
        {check.checkRunId && (
          <span className="font-mono">
            {t('auto.components.editor.CheckRunDetailsPanel.aa8494ae3c', 'check #')}
            {check.checkRunId}
          </span>
        )}
        {check.workflowRunId && (
          <span className="font-mono">
            {t('auto.components.editor.CheckRunDetailsPanel.2dd5ddabc4', 'workflow #')}
            {check.workflowRunId}
          </span>
        )}
      </div>
    </div>
  )
}
