import os from 'node:os'
import { app } from 'electron'
import { sanitizeCrashReportString } from '#shared/crash-reporting/crash-report-redaction'
import type { CrashReportDiagnosticBundle } from '#shared/crash-reporting/crash-reporting-diagnostic-bundle'
import { collectDiagnosticBundle, getDiagnosticsStatus } from '../../observability/index'
import { resolveDiagnosticOrcaChannel } from '../../observability/diagnostic-upload-endpoint'
import type { FeedbackSubmitResult } from '#shared/feedback/feedback-submit-contract'
import { errorMessage } from '#shared/errors/error-message'

export type FeedbackDiagnosticBundleAttachment = {
  bundleSubmissionId: string
  content: string
  bytes: number
  spanCount: number
}

const CRASH_REPORT_LOG_LOOKBACK_MINUTES = 3 * 24 * 60

type CrashDiagnosticBundleAttachment = {
  readonly diagnosticBundle: CrashReportDiagnosticBundle
  readonly feedbackDiagnosticBundle?: FeedbackDiagnosticBundleAttachment
}

function formatUnknownError(error: unknown): string {
  return sanitizeCrashReportString(errorMessage(error))
}

function skippedCrashDiagnosticBundle(): CrashDiagnosticBundleAttachment {
  return {
    diagnosticBundle: {
      status: 'not_uploaded',
      reason: 'diagnostic log upload skipped by user'
    }
  }
}

async function collectCrashDiagnosticBundleAttachment(
  nativeHangCaptureId?: string
): Promise<CrashDiagnosticBundleAttachment> {
  const status = getDiagnosticsStatus()
  if (!status.bundleEnabled) {
    return {
      diagnosticBundle: {
        status: 'not_uploaded',
        reason: status.disabledReason ?? 'diagnostic bundle collection is disabled'
      }
    }
  }

  let bundle: Awaited<ReturnType<typeof collectDiagnosticBundle>>
  try {
    bundle = await collectDiagnosticBundle({
      appVersion: app.getVersion(),
      platform: os.platform(),
      arch: os.arch(),
      osRelease: os.release(),
      orcaChannel: resolveDiagnosticOrcaChannel(),
      // Reports after relaunch need logs older than the default 30-minute support window.
      lookbackMinutes: CRASH_REPORT_LOG_LOOKBACK_MINUTES,
      nativeHangCaptureId
    })
  } catch (error) {
    return { diagnosticBundle: { status: 'not_uploaded', reason: formatUnknownError(error) } }
  }

  return {
    diagnosticBundle: {
      status: 'attached',
      bundleSubmissionId: bundle.bundleSubmissionId,
      bytes: bundle.bytes,
      spanCount: bundle.spanCount
    },
    feedbackDiagnosticBundle: {
      bundleSubmissionId: bundle.bundleSubmissionId,
      content: bundle.payload,
      bytes: bundle.bytes,
      spanCount: bundle.spanCount
    }
  }
}

export async function prepareCrashDiagnosticBundle(
  includeDiagnosticLogs: boolean,
  nativeHangCaptureId?: string
): Promise<CrashDiagnosticBundleAttachment> {
  return includeDiagnosticLogs
    ? collectCrashDiagnosticBundleAttachment(nativeHangCaptureId)
    : skippedCrashDiagnosticBundle()
}

export function diagnosticBundleForReportOnlyRetry(
  attachment: CrashDiagnosticBundleAttachment
): CrashReportDiagnosticBundle | undefined {
  const bundle = attachment.feedbackDiagnosticBundle
  if (!bundle) {
    return undefined
  }
  return {
    status: 'not_uploaded',
    reason: 'diagnostic log attachment could not be sent; report retried without logs',
    bundleSubmissionId: bundle.bundleSubmissionId,
    bytes: bundle.bytes,
    spanCount: bundle.spanCount
  }
}

export function resolveSubmittedDiagnosticBundle(
  attachment: CrashDiagnosticBundleAttachment,
  result: FeedbackSubmitResult
): CrashReportDiagnosticBundle {
  const bundle = attachment.feedbackDiagnosticBundle
  if (!bundle) {
    return attachment.diagnosticBundle
  }
  const failure =
    result.diagnosticBundleFailure ??
    (!result.ok ? { status: result.status, error: result.error } : undefined)
  if (!failure) {
    return attachment.diagnosticBundle
  }
  return {
    status: 'not_uploaded',
    reason: `diagnostic log attachment failed: ${formatUnknownError(failure.error)}`,
    bundleSubmissionId: bundle.bundleSubmissionId,
    bytes: bundle.bytes,
    spanCount: bundle.spanCount
  }
}
