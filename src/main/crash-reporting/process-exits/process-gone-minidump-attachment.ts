import { sanitizeCrashReportDetails } from '../../../shared/crash-reporting/crash-report-redaction'
import { drainActiveSinkAsync, startSpan } from '../../observability/tracer'
import type { CrashReportStore } from '../reports/crash-report-store'
import { minidumpSignatureDetails } from '../minidumps/minidump-crash-signature'
import type { CapturedMinidump } from '../capture/crashpad-capture'

type CrashReportRecorderStore = Pick<CrashReportStore, 'attachDetails'>
export type MinidumpCapture = (
  crashedAtMs: number,
  expectedProcessType: string
) => Promise<CapturedMinidump | null>

/** Attach the asynchronously-written Crashpad signature after recovery can continue. */
export async function attachProcessGoneMinidumpSignature(
  store: CrashReportRecorderStore,
  reportId: string,
  crashedAtMs: number,
  expectedProcessType: string | null,
  capture: MinidumpCapture
): Promise<void> {
  const captured = expectedProcessType ? await capture(crashedAtMs, expectedProcessType) : null
  if (!captured) {
    await store.attachDetails(reportId, { minidumpStatus: 'absent' })
    return
  }
  const signatureDetails = sanitizeCrashReportDetails(minidumpSignatureDetails(captured.signature))
  await store.attachDetails(reportId, {
    ...signatureDetails,
    minidumpStatus: 'captured',
    minidumpPath: captured.filePath,
    minidumpBytes: captured.sizeBytes
  })
  const span = startSpan('electron.minidump_signature', {
    attributes: {
      'crash.report_id': reportId,
      'crash.minidump_bytes': captured.sizeBytes,
      ...signatureDetails
    }
  })
  span.end()
  drainActiveSinkAsync()
}
