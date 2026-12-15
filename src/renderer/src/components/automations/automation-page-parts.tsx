import React from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import type { AutomationRun } from '../../../../shared/automations/history/automation-run'
import type { PendingAutomationSetupReview } from './authoring/automation-setup-review'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { formatUiNarrowRelativeTime } from '@/i18n/relative-time-format'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'

// Reuse one formatter across run cells; per-cell construction dominates large-history rendering.
const AUTOMATION_DATE_TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit'
}

export function formatAutomationDateTime(
  value: number | null | undefined,
  t: Translate = translate,
  intlLocale?: string
): string {
  if (!value) {
    return t('auto.components.automations.automationPageParts.never', 'Never')
  }
  return uiDateTimeFormat(AUTOMATION_DATE_TIME_OPTIONS, intlLocale).format(value)
}

export function formatAutomationRelativeTime(
  value: number | null | undefined,
  now = Date.now(),
  t: Translate = translate,
  intlLocale?: string
): string | null {
  if (!value) {
    return null
  }
  const diffMs = value - now
  const absMs = Math.abs(diffMs)
  const minuteMs = 60 * 1000
  const hourMs = 60 * minuteMs
  const dayMs = 24 * hourMs
  const sign = diffMs >= 0 ? 1 : -1
  if (absMs < minuteMs) {
    return t('auto.components.automations.automationPageParts.now', 'now')
  }
  const minutes = Math.round(absMs / minuteMs)
  if (minutes < 60) {
    return formatUiNarrowRelativeTime(sign * minutes, 'minute', intlLocale)
  }
  const hours = Math.round(absMs / hourMs)
  if (hours < 24) {
    return formatUiNarrowRelativeTime(sign * hours, 'hour', intlLocale)
  }
  return formatUiNarrowRelativeTime(sign * Math.round(absMs / dayMs), 'day', intlLocale)
}

/** Compact list form: relative when known, else the date; the full date belongs in a tooltip. */
export function formatAutomationNextRun(
  value: number | null | undefined,
  now = Date.now(),
  t: Translate = translate,
  intlLocale?: string
): string {
  // Why: a passed next run waits on its scheduler; "20h ago" would read as history.
  if (value && now - value >= 60 * 1000) {
    return t('auto.components.automations.automationPageParts.nextRunDue', 'Due')
  }
  return (
    formatAutomationRelativeTime(value, now, t, intlLocale) ??
    formatAutomationDateTime(value, t, intlLocale)
  )
}

export function formatAutomationDateTimeWithRelative(
  value: number | null | undefined,
  now = Date.now(),
  t?: Translate,
  intlLocale?: string
): string {
  const absolute = formatAutomationDateTime(value, t, intlLocale)
  const relative = formatAutomationRelativeTime(value, now, t, intlLocale)
  return relative ? `${absolute} (${relative})` : absolute
}

export function getAutomationRunStatusLabel(
  status: AutomationRun['status'],
  t: Translate = translate
): string {
  switch (status) {
    case 'pending':
      return t('auto.components.automations.automationPageParts.runStatusPending', 'Queued')
    case 'dispatching':
      return t('auto.components.automations.automationPageParts.runStatusDispatching', 'Starting')
    case 'dispatched':
      return t('auto.components.automations.automationPageParts.runStatusDispatched', 'Launched')
    case 'waiting_for_input':
      return t(
        'auto.components.automations.automationPageParts.runStatusWaitingForInput',
        'Needs input'
      )
    case 'completed':
      return t('auto.components.automations.automationPageParts.runStatusCompleted', 'Done')
    case 'skipped_precheck':
      return t(
        'auto.components.automations.automationPageParts.runStatusSkippedPrecheck',
        'Precheck skipped'
      )
    case 'skipped_missed':
      return t('auto.components.automations.automationPageParts.runStatusSkippedMissed', 'Skipped')
    case 'skipped_unavailable':
      return t(
        'auto.components.automations.automationPageParts.runStatusSkippedUnavailable',
        'Unavailable'
      )
    case 'skipped_needs_interactive_auth':
      return t(
        'auto.components.automations.automationPageParts.runStatusSkippedNeedsInteractiveAuth',
        'Needs credentials'
      )
    case 'dispatch_failed':
      return t('auto.components.automations.automationPageParts.runStatusDispatchFailed', 'Failed')
    case 'paused':
      return t('auto.components.automations.automationPageParts.runStatusPaused', 'Paused')
    case 'cancelled':
      return t('auto.components.automations.automationPageParts.runStatusCancelled', 'Cancelled')
  }
}

export const AUTOMATION_EDITOR_SECTION_LABEL_CLASS =
  'text-[11px] font-semibold uppercase tracking-[0.05em]'

export function Field({
  label,
  children,
  className,
  labelClassName
}: {
  label: React.ReactNode
  children: React.ReactNode
  className?: string
  labelClassName?: string
}): React.JSX.Element {
  return (
    <div className={cn('min-w-0 space-y-1.5', className)}>
      <div className={cn('text-xs text-muted-foreground', labelClassName)}>{label}</div>
      {children}
    </div>
  )
}

export function AutomationRunErrorNotice({
  label,
  error,
  action,
  className
}: {
  label: string
  error: string
  /** The one step that fixes this failure, when there is one. */
  action?: React.ReactNode
  className?: string
}): React.JSX.Element {
  return (
    <div
      role="alert"
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive',
        className
      )}
    >
      <span className="min-w-0 flex-1 wrap-anywhere">
        <span className="font-medium">{label}</span> {error}
      </span>
      {action}
    </div>
  )
}

function describeAutomationRunWait(run: AutomationRun, t: Translate): string {
  switch (run.waitingForInput?.kind) {
    case 'question':
      return t(
        'auto.components.automations.automationPageParts.waitingQuestion',
        'The agent asked a question and is waiting for your answer.'
      )
    case 'approval':
      return t(
        'auto.components.automations.automationPageParts.waitingApproval',
        'The agent is waiting for you to approve an action.'
      )
    case 'workflow_approval':
      return t(
        'auto.components.automations.automationPageParts.waitingWorkflowApproval',
        'The workflow is waiting for you to choose how to continue.'
      )
    case 'hooks_review':
      return t(
        'auto.components.automations.automationPageParts.waitingHooksReview',
        'The agent is waiting for you to review new or changed hooks.'
      )
    case 'prompt':
    case undefined:
      break
  }
  // Also covers a kind a newer host sends.
  return t(
    'auto.components.automations.automationPageParts.waitingPrompt',
    'The agent is waiting for your input.'
  )
}

/** A run blocked on the user; Topo keeps watching it once they answer in its session. */
export function AutomationRunWaitingNotice({
  run,
  onOpen,
  className
}: {
  run: AutomationRun
  /** Absent when the run's session can no longer be opened from here. */
  onOpen?: () => void
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const detail = run.waitingForInput?.detail
  return (
    <div
      role="status"
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2 text-sm text-status-warning-text',
        className
      )}
    >
      <span className="min-w-0 flex-1">
        {describeAutomationRunWait(run, t)}
        {detail ? <span className="block truncate font-medium">{detail}</span> : null}
      </span>
      {onOpen ? (
        <Button type="button" variant="outline" size="xs" onClick={onOpen}>
          {t(
            'auto.components.automations.runViewState.openSessionToAnswer',
            'Open session to answer'
          )}
        </Button>
      ) : null}
    </div>
  )
}

/** The run's new workspace skipped setup because its branch's setup differs from the approved one. */
export function AutomationRunSetupSkippedNotice({
  review,
  onReview,
  className
}: {
  /** Null once the automation approved setup again. */
  review: PendingAutomationSetupReview | null
  onReview?: () => void
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const canReview = Boolean(review?.content && onReview)
  return (
    <div
      role="status"
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2 text-sm text-status-warning-text',
        className
      )}
    >
      <span className="min-w-0 flex-1">
        {!review
          ? t(
              'automations.setupTrust.skippedSinceApproved',
              "Setup didn't run for this run because its branch's topo.yaml setup commands changed. They've since been approved, so later runs run them."
            )
          : canReview
            ? t(
                'automations.setupTrust.skippedReview',
                "Setup didn't run: this run's branch has different topo.yaml setup commands than the ones approved for this automation. Review them to run setup in later runs."
              )
            : t(
                'auto.components.automations.AutomationsPage.setupSkippedChanged',
                "Setup didn't run: this run's branch has different topo.yaml setup commands than the ones approved when the automation was saved. Save the automation again to review the current commands."
              )}
      </span>
      {canReview ? (
        <Button type="button" variant="outline" size="xs" onClick={onReview}>
          {t('automations.setupTrust.reviewAction', 'Review setup')}
        </Button>
      ) : null}
    </div>
  )
}
