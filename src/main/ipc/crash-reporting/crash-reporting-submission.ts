import os from 'node:os'
import { app } from 'electron'
import type { CrashReportDiagnosticBundle } from '#shared/crash-reporting/crash-reporting-diagnostic-bundle'
import {
  type CrashReportRecord,
  type CrashReportSubmitArgs,
  type CrashReportSubmitResult,
  formatCrashReportText,
  formatUncapturedCrashReportText
} from '#shared/crash-reporting/crash-reporting'
import type { CrashReportStore } from '../../crash-reporting/reports/crash-report-store'
import {
  diagnosticBundleForReportOnlyRetry,
  prepareCrashDiagnosticBundle,
  resolveSubmittedDiagnosticBundle
} from '../../crash-reporting/reports/crash-feedback-diagnostic-bundle'
import {
  getRequestedCrashReport,
  inFlightSubmissions,
  rememberSubmittedReportId,
  submittedReportIds
} from './crash-reporting-sendable-reports'
import { translateMain } from '../../i18n/main-i18n'
import type { FeedbackSubmitResult } from '#shared/feedback/feedback-submit-contract'
import type { submitFeedback as SendFeedback } from '../feedback/feedback'

export function buildUncapturedCrashReportText(
  args?: Pick<CrashReportSubmitArgs, 'reportId' | 'notes'>,
  diagnosticBundle?: CrashReportDiagnosticBundle
): string {
  return formatUncapturedCrashReportText(
    {
      reportSource: args?.reportId ? 'requested_report_unavailable' : 'help_menu',
      createdAt: new Date().toISOString(),
      appVersion: app.getVersion(),
      platform: os.platform(),
      osRelease: os.release(),
      arch: os.arch(),
      electronVersion: process.versions.electron ?? 'unknown',
      chromeVersion: process.versions.chrome ?? 'unknown'
    },
    args?.notes,
    diagnosticBundle
  )
}

type CrashDiagnosticUpload = Awaited<ReturnType<typeof prepareCrashDiagnosticBundle>>

/** The report with its logs, and a text without them for when the logs cannot be sent. */
function crashFeedback(
  args: CrashReportSubmitArgs,
  upload: CrashDiagnosticUpload,
  describe: (diagnosticBundle?: CrashReportDiagnosticBundle) => string
): Parameters<typeof SendFeedback>[0] {
  const reportOnlyDiagnosticBundle = diagnosticBundleForReportOnlyRetry(upload)
  return {
    feedback: describe(upload.diagnosticBundle),
    submissionType: 'crash',
    submitAnonymously: args.submitAnonymously,
    githubLogin: args.githubLogin,
    githubEmail: args.githubEmail,
    ...(upload.feedbackDiagnosticBundle
      ? {
          diagnosticBundle: upload.feedbackDiagnosticBundle,
          feedbackWithoutDiagnosticBundle: describe(reportOnlyDiagnosticBundle)
        }
      : {})
  }
}

function crashSubmitResult(
  result: FeedbackSubmitResult,
  report: CrashReportRecord | null,
  diagnosticBundle: CrashReportDiagnosticBundle
): CrashReportSubmitResult {
  return result.ok
    ? { ok: true, report, diagnosticBundle }
    : {
        // Only sanitized bundle reasons may cross IPC; raw failures can include endpoint details.
        ok: false,
        status: result.status,
        error: result.error,
        report,
        diagnosticBundle
      }
}

export async function submitCrashReport(
  store: CrashReportStore,
  args: CrashReportSubmitArgs
): Promise<CrashReportSubmitResult> {
  // Keep feedback.ts out of the boot module graph; crash submission is the only eager importer.
  const { submitFeedback } = await import('../feedback/feedback')
  const report = await getRequestedCrashReport(store, args)
  if (!report) {
    const upload = await prepareCrashDiagnosticBundle(args.includeDiagnosticLogs !== false)
    const result = await submitFeedback(
      crashFeedback(args, upload, (bundle) => buildUncapturedCrashReportText(args, bundle))
    )
    const diagnosticBundle = resolveSubmittedDiagnosticBundle(upload, result)
    return crashSubmitResult(result, null, diagnosticBundle)
  }
  const canSubmitDismissedReport = Boolean(args.reportId && report.status === 'dismissed')
  if (
    (!canSubmitDismissedReport && report.status !== 'pending') ||
    submittedReportIds.has(report.id)
  ) {
    return {
      ok: true,
      report: submittedReportIds.has(report.id) ? { ...report, status: 'sent' } : report
    }
  }
  if (inFlightSubmissions.has(report.id)) {
    return {
      ok: false,
      status: null,
      error: translateMain(
        'crashReporting.errors.submissionInProgress',
        'Crash report submission already in progress.'
      ),
      report
    }
  }

  inFlightSubmissions.add(report.id)
  try {
    const upload = await prepareCrashDiagnosticBundle(
      args.includeDiagnosticLogs !== false,
      report.reason === 'main-thread-hang' && typeof report.details.captureId === 'string'
        ? report.details.captureId
        : undefined
    )
    const result = await submitFeedback(
      crashFeedback(args, upload, (bundle) => formatCrashReportText(report, args.notes, bundle))
    )
    const diagnosticBundle = resolveSubmittedDiagnosticBundle(upload, result)
    if (!result.ok) {
      return crashSubmitResult(result, report, diagnosticBundle)
    }
    rememberSubmittedReportId(report.id)
    // Startup prompts dismiss before sending; successful uploads must update dismissed storage.
    const wasDismissed = report.status === 'dismissed'
    let sent: CrashReportRecord | null = null
    try {
      sent = await (wasDismissed ? store.markDismissedSent(report.id) : store.markSent(report.id))
    } catch (error) {
      // Upload already succeeded; local persistence failure must not invite duplicate sends.
      console.error(
        `[crash-reporting] Failed to mark ${wasDismissed ? 'dismissed ' : ''}crash report sent:`,
        error
      )
    }
    return crashSubmitResult(result, sent ?? { ...report, status: 'sent' }, diagnosticBundle)
  } finally {
    inFlightSubmissions.delete(report.id)
  }
}
