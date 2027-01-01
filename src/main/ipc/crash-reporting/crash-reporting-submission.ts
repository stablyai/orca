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

/** Sends the report with its logs, and a text without them for when the logs cannot be sent. */
async function sendCrashFeedback(
  submitFeedback: typeof SendFeedback,
  args: CrashReportSubmitArgs,
  upload: CrashDiagnosticUpload,
  describe: (diagnosticBundle?: CrashReportDiagnosticBundle) => string
): Promise<{ result: FeedbackSubmitResult; diagnosticBundle: CrashReportDiagnosticBundle }> {
  const reportOnlyDiagnosticBundle = diagnosticBundleForReportOnlyRetry(upload)
  const result = await submitFeedback({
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
  })
  return { result, diagnosticBundle: resolveSubmittedDiagnosticBundle(upload, result) }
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

/** The upload already succeeded, so a failed save must not invite a second send. */
async function markCrashReportSent(
  store: CrashReportStore,
  report: CrashReportRecord
): Promise<CrashReportRecord> {
  // Startup prompts dismiss before sending; successful uploads must update dismissed storage.
  const wasDismissed = report.status === 'dismissed'
  try {
    const sent = await (wasDismissed
      ? store.markDismissedSent(report.id)
      : store.markSent(report.id))
    return sent ?? { ...report, status: 'sent' }
  } catch (error) {
    console.error(
      `[crash-reporting] Failed to mark ${wasDismissed ? 'dismissed ' : ''}crash report sent:`,
      error
    )
    return { ...report, status: 'sent' }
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
    const { result, diagnosticBundle } = await sendCrashFeedback(
      submitFeedback,
      args,
      upload,
      (bundle) => buildUncapturedCrashReportText(args, bundle)
    )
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
    const { result, diagnosticBundle } = await sendCrashFeedback(
      submitFeedback,
      args,
      upload,
      (bundle) => formatCrashReportText(report, args.notes, bundle)
    )
    if (!result.ok) {
      return crashSubmitResult(result, report, diagnosticBundle)
    }
    rememberSubmittedReportId(report.id)
    return crashSubmitResult(result, await markCrashReportSent(store, report), diagnosticBundle)
  } finally {
    inFlightSubmissions.delete(report.id)
  }
}
