import { sanitizeCrashReportDetails } from '../../../shared/crash-reporting/crash-report-redaction'
import { drainActiveSinkAsync, startSpan } from '../../observability/tracer'
import { readCrashpadPipeState } from '../../windows/crashpad-pipe-state'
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
  capture: MinidumpCapture,
  exitCode: number | null = null
): Promise<void> {
  if (
    process.platform === 'win32' &&
    expectedProcessType === 'renderer' &&
    exitCode !== null &&
    exitCode >>> 0 === 0xffff7001
  ) {
    void readCrashpadPipeState()
      .then((crashpadPipeState) => store.attachDetails(reportId, { crashpadPipeState }))
      .catch(() => {})
  }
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
