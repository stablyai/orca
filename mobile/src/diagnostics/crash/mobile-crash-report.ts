import {
  formatCrashReportTextWithHeader,
  type CrashReportDetailValue,
  type CrashReportStatus
} from '../../../../src/shared/crash-reporting/crash-reporting'

/** Where it ran: the app's own JS, a page a desktop served, or native code. */
export type MobileCrashSource = 'mobile-app' | 'mobile-page' | 'mobile-native'

export type MobileCrashReason =
  // The app died.
  | 'fatal-js-error'
  | 'native-crash'
  | 'not-responding'
  // A screen failed and the app kept running.
  | 'react-error-boundary'
  | 'page-fault'

export type MobileCrashEnvironment = {
  appVersion: string
  appBuild: string
  platform: 'android' | 'ios'
  osRelease: string
  device: string
}

export type MobileCrashReport = MobileCrashEnvironment & {
  id: string
  createdAt: string
  status: CrashReportStatus
  source: MobileCrashSource
  processType: string
  reason: MobileCrashReason
  /** The desktop that built and served the page; a page crash is fixed by updating it, not the app. */
  desktopVersion?: string
  pageBuildId?: string
  /** One per distinct crash; the store asks about each once per build. */
  signature: string | null
  /** Saved without asking: a page fault the shell may still recover from on its own. */
  held?: boolean
  details: Record<string, CrashReportDetailValue>
}

export type MobileCrashReportInput = Pick<
  MobileCrashReport,
  'source' | 'processType' | 'reason' | 'desktopVersion' | 'pageBuildId'
> & {
  details: Record<string, unknown>
  /** The build that crashed, when it is not the one recording: a native crash is read at a later launch. */
  crashedBuild?: { appVersion: string; appBuild: string }
}

// MetricKit may deliver a crash after an OS update. Keep its metadata separate from the reporting launch.
export function metricKitDetails(
  entry: Record<string, unknown>
): Record<string, CrashReportDetailValue> {
  const { crashOS, crashArchitecture, stackSelection, stackTruncated } = entry
  const details: Record<string, CrashReportDetailValue> = {}
  if (
    typeof crashOS === 'string' &&
    crashOS.length <= 64 &&
    /^(?:(?:iPhone OS|iOS|iPadOS) )?\d{1,3}(?:\.\d{1,3}){0,2}(?: \(\d{1,3}[A-Z]\d{1,6}[a-z]?\))?$/.test(
      crashOS
    )
  ) {
    details.crash_os = crashOS
  }
  if (
    crashArchitecture === 'arm64' ||
    crashArchitecture === 'arm64e' ||
    crashArchitecture === 'x86_64'
  ) {
    details.crash_architecture = crashArchitecture
  }
  if (
    stackSelection === 'attributed' ||
    stackSelection === 'fallback' ||
    stackSelection === 'unavailable'
  ) {
    details.stack_selection = stackSelection
  }
  if (stackTruncated === true) {
    details.stack_truncated = true
  }
  return details
}

/** The app kept running, so the report is offered where it happened instead of at the next launch. */
export function isContainedMobileCrash(report: Pick<MobileCrashReport, 'reason'>): boolean {
  return report.reason === 'react-error-boundary' || report.reason === 'page-fault'
}

// FNV-1a: the signature only has to tell one crash from another on this phone.
function hash(text: string): string {
  let value = 0x811c9dc5
  for (let index = 0; index < text.length; index++) {
    value ^= text.charCodeAt(index)
    value = Math.imul(value, 0x01000193)
  }
  return (value >>> 0).toString(16).padStart(8, '0')
}

/** Null when nothing tells this crash from another of its kind, so it cannot be called a repeat. */
export function mobileCrashSignature(input: MobileCrashReportInput): string | null {
  const { error_name: name, error_message: message, error_stack, native_stack } = input.details
  if (input.source === 'mobile-native') {
    // Every abort ends in the same system frames; only the whole stack tells two apart.
    return typeof native_stack === 'string' && native_stack !== ''
      ? hash([input.processType, input.reason, name, message, native_stack].join('\u0000'))
      : null
  }
  const top = typeof error_stack === 'string' ? error_stack.split('\n').slice(0, 3).join('\n') : ''
  return hash([input.processType, input.reason, name, message, top].join('\u0000'))
}

/** The build a repeat is judged against: a page crash returns with its page, whatever the app's build. */
export function mobileCrashBuild(
  report: Pick<MobileCrashReport, 'pageBuildId' | 'platform' | 'appVersion' | 'appBuild'>
): string {
  return report.pageBuildId ?? `${report.platform}-${report.appVersion}-${report.appBuild}`
}

/** The text the user reads under Details and the one that is sent; same line labels as the desktop's. */
export function formatMobileCrashReportText(report: MobileCrashReport, notes?: string): string {
  return formatCrashReportTextWithHeader(
    [
      `Report ID: ${report.id}`,
      `Created: ${report.createdAt}`,
      `Status: ${report.status}`,
      `Source: ${report.source}`,
      `Process: ${report.processType}`,
      `Reason: ${report.reason}`,
      `App version: ${report.appVersion} (${report.appBuild})`,
      `Platform: ${report.platform} ${report.osRelease} ${report.device}`,
      ...(report.desktopVersion ? [`Desktop version: ${report.desktopVersion}`] : []),
      ...(report.pageBuildId ? [`Page build: ${report.pageBuildId}`] : [])
    ],
    report,
    notes
  )
}
