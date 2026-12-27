import os from 'node:os'
import { app } from 'electron'
import type { CrashReportDiagnosticBundle } from '../../../shared/crash-reporting/crash-reporting-diagnostic-bundle'
import {
  type CrashReportSubmitArgs,
  type CrashReportSubmitResult,
  formatCrashReportText,
  formatUncapturedCrashReportText
} from '../../../shared/crash-reporting/crash-reporting'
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

export async function submitCrashReport(
  store: CrashReportStore,
  args: CrashReportSubmitArgs
): Promise<CrashReportSubmitResult> {
  // Keep feedback.ts out of the boot module graph; crash submission is the only eager importer.
  const { submitFeedback } = await import('../feedback/feedback')
  const report = await getRequestedCrashReport(store, args)
  if (!report) {
    const diagnosticUpload = await prepareCrashDiagnosticBundle(
      args.includeDiagnosticLogs !== false
    )
    const diagnosticBundle = diagnosticUpload.diagnosticBundle
    const reportOnlyDiagnosticBundle = diagnosticBundleForReportOnlyRetry(diagnosticUpload)
    const result = await submitFeedback({
      feedback: buildUncapturedCrashReportText(args, diagnosticBundle),
      submissionType: 'crash',
      submitAnonymously: args.submitAnonymously,
      githubLogin: args.githubLogin,
      githubEmail: args.githubEmail,
      ...(diagnosticUpload.feedbackDiagnosticBundle
        ? {
            diagnosticBundle: diagnosticUpload.feedbackDiagnosticBundle,
            feedbackWithoutDiagnosticBundle: buildUncapturedCrashReportText(
              args,
              reportOnlyDiagnosticBundle
            )
          }
        : {})
    })
    const submittedDiagnosticBundle = resolveSubmittedDiagnosticBundle(diagnosticUpload, result)
    return result.ok
      ? { ok: true, report: null, diagnosticBundle: submittedDiagnosticBundle }
      : {
          // Only sanitized bundle reasons may cross IPC; raw failures can include endpoint details.
          ok: false,
          status: result.status,
          error: result.error,
          report: null,
          diagnosticBundle: submittedDiagnosticBundle
        }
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
    const diagnosticUpload = await prepareCrashDiagnosticBundle(
      args.includeDiagnosticLogs !== false,
      report.reason === 'main-thread-hang' && typeof report.details.captureId === 'string'
        ? report.details.captureId
        : undefined
    )
    const diagnosticBundle = diagnosticUpload.diagnosticBundle
    const reportOnlyDiagnosticBundle = diagnosticBundleForReportOnlyRetry(diagnosticUpload)
    const result = await submitFeedback({
      feedback: formatCrashReportText(report, args.notes, diagnosticBundle),
      submissionType: 'crash',
      submitAnonymously: args.submitAnonymously,
      githubLogin: args.githubLogin,
      githubEmail: args.githubEmail,
      ...(diagnosticUpload.feedbackDiagnosticBundle
        ? {
            diagnosticBundle: diagnosticUpload.feedbackDiagnosticBundle,
            feedbackWithoutDiagnosticBundle: formatCrashReportText(
              report,
              args.notes,
              reportOnlyDiagnosticBundle
            )
          }
        : {})
    })
    const submittedDiagnosticBundle = resolveSubmittedDiagnosticBundle(diagnosticUpload, result)
    if (!result.ok) {
      return {
        // Preserve the allow-listed renderer contract without internal transport diagnostics.
        ok: false,
        status: result.status,
        error: result.error,
        report,
        diagnosticBundle: submittedDiagnosticBundle
      }
    }
    rememberSubmittedReportId(report.id)
    if (report.status === 'dismissed') {
      try {
        // Startup prompts dismiss before sending; successful uploads must update dismissed storage.
        const sent = await store.markDismissedSent(report.id)
        return {
          ok: true,
          report: sent ?? { ...report, status: 'sent' },
          diagnosticBundle: submittedDiagnosticBundle
        }
      } catch (error) {
        console.error('[crash-reporting] Failed to mark dismissed crash report sent:', error)
        return {
          ok: true,
          report: { ...report, status: 'sent' },
          diagnosticBundle: submittedDiagnosticBundle
        }
      }
    }
    try {
      const sent = await store.markSent(report.id)
      return {
        ok: true,
        report: sent ?? { ...report, status: 'sent' },
        diagnosticBundle: submittedDiagnosticBundle
      }
    } catch (error) {
      // Upload already succeeded; local persistence failure must not invite duplicate sends.
      console.error('[crash-reporting] Failed to mark crash report sent:', error)
      return {
        ok: true,
        report: { ...report, status: 'sent' },
        diagnosticBundle: submittedDiagnosticBundle
      }
    }
  } finally {
    inFlightSubmissions.delete(report.id)
  }
}
