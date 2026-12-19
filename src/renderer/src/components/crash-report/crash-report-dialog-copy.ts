import { isUpstreamReportUploadEnabled } from '../../../../shared/upstream-services'
import {
  isReactErrorBoundaryReport,
  type CrashReportRecord
} from '../../../../shared/crash-reporting/crash-reporting'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export function formatSummary(report: CrashReportRecord, t: Translate = translate): string {
  if (report.reason === 'main-thread-hang') {
    return t('crashReport.freeze.summary', 'Quibo stopped responding')
  }
  if (isReactErrorBoundaryReport(report)) {
    const surface = typeof report.details.surface === 'string' ? report.details.surface : null
    return surface
      ? t(
          'auto.components.crash.report.CrashReportDialogSurface.renderErrorIn',
          'React render error in {{surface}}',
          { surface }
        )
      : t('auto.components.crash.report.CrashReportDialogSurface.renderError', 'React render error')
  }
  return `${report.processType} ${report.reason}${
    report.exitCode === null ? '' : ` (exit ${report.exitCode})`
  }`
}

export function getDialogTitle(report: CrashReportRecord | null, t: Translate = translate): string {
  if (report?.reason === 'main-thread-hang') {
    return t('crashReport.freeze.title', 'Report a freeze')
  }
  if (!report) {
    return t('auto.components.crash.report.CrashReportDialogSurface.reportTitle', 'Report a crash')
  }
  return report && isReactErrorBoundaryReport(report)
    ? t(
        'auto.components.crash.report.CrashReportDialogSurface.uiErrorTitle',
        'Quibo hit a recoverable UI error'
      )
    : t(
        'auto.components.crash.report.CrashReportDialogSurface.closedTitle',
        'Quibo closed unexpectedly'
      )
}

export function getDialogDescription(
  report: CrashReportRecord | null,
  t: Translate = translate
): string {
  if (!isUpstreamReportUploadEnabled()) {
    return t(
      'crashReport.localBuildDescription',
      'This local build does not send reports. You can copy the details.'
    )
  }
  if (report?.reason === 'main-thread-hang') {
    return t(
      'crashReport.freeze.description',
      'Send the saved freeze report to help us understand what happened.'
    )
  }
  if (!report) {
    return t(
      'auto.components.crash.report.CrashReportDialogSurface.reportDescription',
      'Send a privacy-safe crash report. Recent redacted diagnostic logs are included when available.'
    )
  }
  return report && isReactErrorBoundaryReport(report)
    ? t(
        'auto.components.crash.report.CrashReportDialogSurface.uiErrorDescription',
        'Send a privacy-safe diagnostic report to help us understand the failed UI surface.'
      )
    : t(
        'components.crash.report.CrashReportDialogSurface.closedSummary',
        'Send a privacy-safe report so we can fix it.'
      )
}

export function getNotesPlaceholder(
  report: CrashReportRecord | null,
  t: Translate = translate
): string {
  if (report?.reason === 'main-thread-hang') {
    return t('crashReport.freeze.notes', 'Optional: what were you doing before Quibo froze?')
  }
  if (!report) {
    return t(
      'auto.components.crash.report.CrashReportDialogSurface.reportNotesPlaceholder',
      'Optional: what happened?'
    )
  }
  return report && isReactErrorBoundaryReport(report)
    ? t(
        'auto.components.crash.report.CrashReportDialogSurface.uiErrorNotesPlaceholder',
        'Optional: what were you doing before this UI error?'
      )
    : t(
        'components.crash.report.CrashReportDialogSurface.closedNotesQuestion',
        'What were you doing? (optional)'
      )
}
