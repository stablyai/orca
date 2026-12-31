import React, { useMemo } from 'react'
import {
  hasExpandedCommitFailureDetails,
  summarizeCommitFailure
} from '#shared/source-control/recovery/source-control-commit-failure'
import {
  PullPolicyRemoteActionNotice,
  isPullPolicyRemoteActionError
} from './pull-policy-error-notice'
import { SourceControlRecoveryNotice } from './recovery-notice'
import type { CommitNoticesProps } from './commit-area-types'
import { BACKEND_OUTCOME_UNKNOWN_CODE } from '#shared/backend/backend-document-ipc'
import { outcomeUnknownText } from '@/runtime/errors/ipc-error'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { Collapse } from '@/components/ui/collapse'

export function CommitNotices({
  commitError: failure,
  commitFailureFix,
  pushRecovery,
  pushFailureFix,
  recoveryAgent,
  openAiSettings,
  remoteActionError,
  createPrIntentNotice,
  generateError
}: CommitNoticesProps): React.JSX.Element {
  const t = useTranslate()
  const mayBeCommitted = failure === BACKEND_OUTCOME_UNKNOWN_CODE
  const commitError = mayBeCommitted ? outcomeUnknownText(t) : failure
  const commitFailureSummary = useMemo(
    () => (commitError ? summarizeCommitFailure(commitError) : null),
    [commitError]
  )
  const hasCommitFailureDetails = useMemo(
    () =>
      commitError && commitFailureSummary
        ? hasExpandedCommitFailureDetails(commitError, commitFailureSummary)
        : false,
    [commitError, commitFailureSummary]
  )
  return (
    <>
      <Collapse open={Boolean(commitError && commitFailureSummary)}>
        {commitError && commitFailureSummary ? (
          <SourceControlRecoveryNotice
            id="commit-area-error"
            recoveryKind="commit"
            detailsTitle={t(
              'auto.components.right.sidebar.SourceControl.a9bf7c171a',
              'Commit Failed'
            )}
            summary={commitFailureSummary}
            detailText={commitError}
            hasDetails={hasCommitFailureDetails}
            fix={commitFailureFix}
            agent={mayBeCommitted ? { ...recoveryAgent, enabled: false } : recoveryAgent}
            openAiSettings={openAiSettings}
          />
        ) : null}
      </Collapse>
      <Collapse open={Boolean(pushRecovery)}>
        {pushRecovery ? (
          <SourceControlRecoveryNotice
            id="commit-area-push-error"
            recoveryKind="push"
            detailsTitle={t(
              'auto.components.right.sidebar.SourceControl.pushRecovery.a9bf7c171a',
              'Push Failed'
            )}
            summary={pushRecovery.summary}
            detailText={pushRecovery.detailText}
            hasDetails={pushRecovery.hasDetails}
            fix={pushFailureFix}
            agent={recoveryAgent}
            openAiSettings={openAiSettings}
          />
        ) : null}
      </Collapse>
      <Collapse open={Boolean(remoteActionError)}>
        {remoteActionError && isPullPolicyRemoteActionError(remoteActionError) ? (
          <PullPolicyRemoteActionNotice id="commit-area-remote-error" />
        ) : remoteActionError ? (
          <p
            id="commit-area-remote-error"
            role="alert"
            aria-live="polite"
            className="mt-2 pb-1 text-2xs text-destructive [overflow-wrap:anywhere]"
          >
            {remoteActionError}
          </p>
        ) : null}
      </Collapse>
      <Collapse open={Boolean(createPrIntentNotice)}>
        {createPrIntentNotice ? (
          <div
            id="commit-area-create-pr-intent"
            role={createPrIntentNotice.tone === 'destructive' ? 'alert' : 'status'}
            aria-live="polite"
            className={cn(
              'mt-2 flex min-w-0 flex-col items-start gap-1 pb-1 text-2xs',
              createPrIntentNotice.tone === 'destructive'
                ? 'text-destructive'
                : 'text-muted-foreground'
            )}
          >
            {/* Wrap recovery guidance because truncation can hide the required action in narrow sidebars. */}
            <span className="min-w-0 self-stretch break-words [overflow-wrap:anywhere]">
              {createPrIntentNotice.message}
            </span>
            {createPrIntentNotice.action === 'settings' ? (
              <button
                type="button"
                className="text-left font-medium text-foreground underline decoration-border underline-offset-2 hover:decoration-foreground"
                onClick={() => openAiSettings()}
              >
                {t(
                  'auto.components.right.sidebar.SourceControl.473f18758e',
                  'Source Control AI settings'
                )}
              </button>
            ) : null}
          </div>
        ) : null}
      </Collapse>
      <Collapse open={Boolean(generateError)}>
        {generateError ? (
          <p
            id="commit-area-generate-error"
            role="alert"
            aria-live="polite"
            className="mt-2 pb-1 text-2xs text-destructive wrap-anywhere"
          >
            {generateError}
          </p>
        ) : null}
      </Collapse>
    </>
  )
}
