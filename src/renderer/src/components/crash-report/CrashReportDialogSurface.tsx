import { useDeferredValue, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { CopyActionButton } from '@/components/clipboard/CopyActionButton'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogDisclosure } from '@/components/ui/dialog-parts'
import { Label } from '@/components/ui/label'
import { useMountedRef } from '@/hooks/useMountedRef'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import {
  formatCrashReportText,
  type CrashReportRecord
} from '#shared/crash-reporting/crash-reporting'
import type { CrashReportDiagnosticBundle } from '#shared/crash-reporting/crash-reporting-diagnostic-bundle'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import {
  CRASH_REPORT_SUBMIT_FAILURE_TOAST_ID,
  getCrashReportCopySubmissionFailure,
  getCrashReportSubmitFailureNotice,
  getCrashReportSubmitWarningNotice
} from './crash-report-submit-notice'
import { useCrashReportCopy } from './use-crash-report-copy'
import { useCrashReportViewer } from './use-crash-report-viewer'
import { CrashReportNotesField } from './CrashReportNotesField'
import {
  formatSummary,
  getDialogTitle,
  getDialogDescription,
  getNotesPlaceholder
} from './crash-report-dialog-copy'

type CrashReportDialogSurfaceProps = {
  open: boolean
  report: CrashReportRecord | null
  loading: boolean
  onOpenChange: (open: boolean) => void
  onReportChange: (report: CrashReportRecord | null) => void
}

export function CrashReportDialogSurface({
  open,
  report,
  loading,
  onOpenChange,
  onReportChange
}: CrashReportDialogSurfaceProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const mountedRef = useMountedRef()
  const [notes, setNotes] = useState('')
  const guardOutsideDismiss = preventOutsideDismissWhenDirty(() => notes !== '')
  const [includeDiagnosticLogs, setIncludeDiagnosticLogs] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const { viewer, loadViewer, clearViewer } = useCrashReportViewer(mountedRef)
  const deferredNotes = useDeferredValue(notes)
  const diagnosticText = useMemo(
    // Defer full-payload redaction/truncation so notes typing stays responsive.
    () => (report ? formatCrashReportText(report, deferredNotes) : ''),
    [deferredNotes, report]
  )
  const copyCrashReportDetails = useCrashReportCopy(report, notes)
  const isFreezeReport = report?.reason === 'main-thread-hang'

  useEffect(() => {
    if (!open) {
      clearViewer()
      return
    }
    setIncludeDiagnosticLogs(true)
    loadViewer()
  }, [clearViewer, loadViewer, open])

  const showSubmitFailure = (
    error: unknown,
    diagnosticBundle?: CrashReportDiagnosticBundle
  ): void => {
    const failure = { error, ...(diagnosticBundle ? { diagnosticBundle } : {}) }
    const notice = getCrashReportSubmitFailureNotice(failure, includeDiagnosticLogs, isFreezeReport)
    const copyFailure = getCrashReportCopySubmissionFailure(failure)
    toast.error(notice.title, {
      id: CRASH_REPORT_SUBMIT_FAILURE_TOAST_ID,
      description: notice.description,
      duration: Infinity,
      dismissible: true,
      action: {
        label: notice.actionLabel,
        onClick: () => {
          void copyCrashReportDetails(copyFailure)
        }
      }
    })
  }

  const dismissReportIfNeeded = async (): Promise<void> => {
    if (report?.status === 'pending') {
      await window.api.crashReports.dismiss({ reportId: report.id })
      if (mountedRef.current) {
        onReportChange({ ...report, status: 'dismissed' })
      }
    }
  }

  const handleSubmit = async (): Promise<void> => {
    setSubmitting(true)
    try {
      const result = await window.api.crashReports.submit({
        ...(report ? { reportId: report.id } : {}),
        notes,
        includeDiagnosticLogs,
        // Identity lookup is best-effort; allow anonymous reports when gh is unavailable.
        submitAnonymously: !viewer,
        githubLogin: viewer?.login ?? null,
        githubEmail: null
      })
      if (!result.ok) {
        showSubmitFailure(result.error, result.diagnosticBundle)
        console.error('Failed to submit crash report:', result.error)
        return
      }
      if (!mountedRef.current) {
        return
      }
      onReportChange(result.report)
      setNotes('')
      toast.dismiss(CRASH_REPORT_SUBMIT_FAILURE_TOAST_ID)
      const warningNotice = getCrashReportSubmitWarningNotice(
        result,
        includeDiagnosticLogs,
        isFreezeReport
      )
      if (warningNotice) {
        toast.warning(warningNotice.title, { description: warningNotice.description })
      } else {
        toast.success(
          isFreezeReport
            ? t('crashReport.freeze.sent', 'Freeze report sent.')
            : t('auto.components.crash.report.CrashReportDialog.8e24fe4f75', 'Crash report sent.')
        )
      }
      onOpenChange(false)
    } catch (error) {
      showSubmitFailure(error)
      console.error('Failed to submit crash report:', error)
    } finally {
      if (mountedRef.current) {
        setSubmitting(false)
      }
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (submitting && !nextOpen) {
          return
        }
        if (!nextOpen) {
          clearViewer()
          void dismissReportIfNeeded().finally(() => {
            if (mountedRef.current) {
              onOpenChange(false)
            }
          })
          return
        }
        onOpenChange(true)
      }}
    >
      <DialogContent
        size="form"
        scrollable
        busy={submitting}
        onPointerDownOutside={guardOutsideDismiss}
        onInteractOutside={guardOutsideDismiss}
      >
        <DialogHeader>
          <DialogTitle>{getDialogTitle(report, t)}</DialogTitle>
          <DialogDescription>{getDialogDescription(report, t)}</DialogDescription>
        </DialogHeader>

        {report ? null : (
          <p className="text-[13px] text-muted-foreground">
            {loading
              ? t(
                  'auto.components.crash.report.CrashReportDialog.765591798d',
                  'Checking for crash reports...'
                )
              : t(
                  'auto.components.crash.report.CrashReportDialog.ead6fc0510',
                  'No automatic crash report was captured. You can still send details and include recent diagnostic logs when available.'
                )}
          </p>
        )}
        <CrashReportNotesField
          notes={notes}
          onNotesChange={setNotes}
          placeholder={getNotesPlaceholder(report, t)}
        />
        <div className="flex items-start gap-2">
          <Checkbox
            id="crash-report-attach-diagnostics"
            checked={includeDiagnosticLogs}
            onCheckedChange={(checked) => setIncludeDiagnosticLogs(checked === true)}
            disabled={submitting}
            className="mt-0.5"
          />
          <Label htmlFor="crash-report-attach-diagnostics" variant="dialog">
            {isFreezeReport
              ? t(
                  'crashReport.freeze.includeRedacted',
                  'Include the saved freeze report and recent logs (redacted)'
                )
              : t('crashReport.includeRecentLogsRedacted', 'Include recent logs (redacted)')}
          </Label>
        </div>
        {report ? (
          <DialogDisclosure label={t('crashReport.details', 'Details')} variant="code">
            <div className="text-foreground">{formatSummary(report, t)}</div>
            <div>
              {new Date(
                isFreezeReport && typeof report.details.detectedAt === 'string'
                  ? report.details.detectedAt
                  : report.createdAt
              ).toLocaleString(intlLocale)}{' '}
              · {report.platform} {report.arch} ·{' '}
              {t('auto.components.crash.report.CrashReportDialog.835037edc9', 'Orca')}{' '}
              {report.appVersion}
            </div>
            <pre className="mt-1.5 whitespace-pre-wrap [overflow-wrap:anywhere]">
              {diagnosticText}
            </pre>
          </DialogDisclosure>
        ) : null}

        <DialogFooter
          start={
            <CopyActionButton
              key={report?.id}
              variant="ghost"
              size="sm"
              copy={copyCrashReportDetails}
              disabled={loading}
            >
              {t('crashReport.copyDetails', 'Copy details')}
            </CopyActionButton>
          }
        >
          <DialogCancel>{t('crashReport.dontSend', 'Don’t send')}</DialogCancel>
          <Button type="button" size="sm" onClick={handleSubmit} disabled={loading || submitting}>
            {submitting
              ? t('crashReport.sending', 'Sending…')
              : t('crashReport.sendReport', 'Send report')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
