import { sanitizeCrashReportDetails } from '../../../../src/shared/crash-reporting/crash-report-redaction'
import {
  isContainedMobileCrash,
  mobileCrashBuild,
  mobileCrashSignature,
  type MobileCrashEnvironment,
  type MobileCrashReport,
  type MobileCrashReportInput
} from './mobile-crash-report'

/** How many reports are kept; an importer with a backlog leaves the unsent ones their place. */
export const MAX_MOBILE_CRASH_REPORTS = 5
const MAX_REPORTS = MAX_MOBILE_CRASH_REPORTS
const MAX_SEEN = 64
// A fatal JS error whose own native record (iOS's abort, Android's JavascriptException) has not been
// read yet; `build` is "version build", null in a file written before it was kept.
type NativeEchoMarker = { at: number; build: string | null }

function echoMarker(value: unknown): NativeEchoMarker | null {
  if (typeof value === 'number') {
    return { at: value, build: null }
  }
  return isRecord(value) && typeof value.at === 'number'
    ? { at: value.at, build: typeof value.build === 'string' ? value.build : null }
    : null
}

type CrashFile = {
  reports: MobileCrashReport[]
  /** Crashes already asked about, as "build signature", oldest first. */
  seen: string[]
  awaitingNativeEcho: NativeEchoMarker[]
}

/** Synchronous on purpose: a fatal error ends the process as soon as its handler returns. */
export type MobileCrashStoreFile = {
  read: () => string | null
  write: (text: string) => void
}

export type MobileCrashStore = {
  /** Null for a crash this build was already asked about. */
  record: (input: MobileCrashReportInput, options?: { hold?: boolean }) => MobileCrashReport | null
  /** Newest first, without the held ones. */
  pending: () => MobileCrashReport[]
  /**
   * Ends every hold. With `offer`, the hold of the last held fault recorded (a repeat included) is
   * offered if under two minutes old: it is the fault that just failed. The rest recovered and are
   * forgotten, so they are recorded afresh.
   */
  settleHeld: (offer: boolean) => void
  dismiss: (id: string) => void
  markSent: (id: string) => void
  /**
   * True once per fatal JS error saved between `from` and `to` by the same build (when both sides
   * know theirs): the native record being read is that error's own, and its report already exists.
   */
  takeNativeEcho: (match: { from: number; to: number; build?: string }) => boolean
  /** Called with each report recorded while the app keeps running. */
  subscribe: (listener: (report: MobileCrashReport) => void) => () => void
}

// A fault and the failure screen it leads to are seconds apart; an older hold is another occasion's.
const HELD_OFFER_WINDOW_MS = 2 * 60 * 1000

function seenKeyOf(report: MobileCrashReport): string | null {
  return report.signature === null ? null : `${mobileCrashBuild(report)} ${report.signature}`
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isStoredReport(value: unknown): value is MobileCrashReport {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.status === 'string' &&
    typeof value.reason === 'string' &&
    isRecord(value.details)
  )
}

/** At most MAX_REPORTS, newest first; a hold, never yet offered, gives way before an unsent report. */
function keepWithinCap(reports: MobileCrashReport[]): MobileCrashReport[] {
  const kept = [...reports]
  const rank = (report: MobileCrashReport): number =>
    report.status !== 'pending' ? 0 : report.held ? 1 : 2
  while (kept.length > MAX_REPORTS) {
    // The oldest of the lowest rank goes, a new hold included.
    let drop = kept.length - 1
    for (let index = kept.length - 1; index >= 0; index--) {
      if (rank(kept[index]!) < rank(kept[drop]!)) {
        drop = index
      }
    }
    kept.splice(drop, 1)
  }
  return kept
}

export function createMobileCrashStore(deps: {
  file: MobileCrashStoreFile
  environment: () => MobileCrashEnvironment
  newId: () => string
  now?: () => Date
}): MobileCrashStore {
  const listeners = new Set<(report: MobileCrashReport) => void>()
  // The last held fault this launch, repeat or not: the one a page failure is about.
  let lastHeldKey: string | null = null

  function read(): CrashFile {
    try {
      const parsed: unknown = JSON.parse(deps.file.read() ?? '{}')
      const file = isRecord(parsed) ? parsed : {}
      const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
      return {
        reports: list(file.reports).filter(isStoredReport).slice(0, MAX_REPORTS),
        seen: list(file.seen)
          .filter((key): key is string => typeof key === 'string')
          .slice(-MAX_SEEN),
        awaitingNativeEcho: list(file.awaitingNativeEcho)
          .map(echoMarker)
          .filter((marker) => marker !== null)
          .slice(-MAX_REPORTS)
      }
    } catch {
      // A torn or unreadable file costs the saved reports, never a new one.
      return { reports: [], seen: [], awaitingNativeEcho: [] }
    }
  }

  // Never throws: the callers are the prompt's effects, outside every error boundary.
  function setStatus(id: string, status: MobileCrashReport['status']): void {
    try {
      const file = read()
      const report = file.reports.find((candidate) => candidate.id === id)
      if (!report || report.status === 'sent') {
        return
      }
      report.status = status
      deps.file.write(JSON.stringify(file))
    } catch (failure) {
      console.warn('[crash-report] could not update a saved report', failure)
    }
  }

  return {
    record(input, options) {
      const details = sanitizeCrashReportDetails(input.details)
      const report: MobileCrashReport = {
        ...deps.environment(),
        ...input.crashedBuild,
        id: deps.newId(),
        createdAt: (deps.now?.() ?? new Date()).toISOString(),
        status: 'pending',
        source: input.source,
        processType: input.processType,
        reason: input.reason,
        ...(input.desktopVersion ? { desktopVersion: input.desktopVersion } : {}),
        ...(input.pageBuildId ? { pageBuildId: input.pageBuildId } : {}),
        signature: mobileCrashSignature({ ...input, details }),
        details,
        ...(options?.hold ? { held: true } : {})
      }
      const file = read()
      const seenKey = seenKeyOf(report)
      if (options?.hold) {
        lastHeldKey = seenKey
      }
      // Even a repeat ends in an abort that iOS will report.
      const awaitingNativeEcho =
        report.reason === 'fatal-js-error'
          ? [
              ...file.awaitingNativeEcho,
              { at: Date.parse(report.createdAt), build: `${report.appVersion} ${report.appBuild}` }
            ].slice(-MAX_REPORTS)
          : file.awaitingNativeEcho
      if (seenKey !== null && file.seen.includes(seenKey)) {
        // A fault repeating while its report is on hold is the one being decided on now.
        const onHold = file.reports.find((saved) => saved.held && seenKeyOf(saved) === seenKey)
        // The latest occurrence is the one a failure would offer: its details, the hold's id.
        const reports = onHold
          ? [{ ...report, id: onHold.id }, ...file.reports.filter((saved) => saved !== onHold)]
          : file.reports
        if (onHold || awaitingNativeEcho !== file.awaitingNativeEcho) {
          deps.file.write(
            JSON.stringify({ ...file, reports, awaitingNativeEcho } satisfies CrashFile)
          )
        }
        return null
      }
      const kept = keepWithinCap([report, ...file.reports])
      // A held report pushed out was never offered; its fault must count as new if it returns.
      const evictedHeldKeys = [report, ...file.reports]
        .filter((saved) => saved.held && !kept.includes(saved))
        .map(seenKeyOf)
      const seen = [...file.seen, ...(seenKey === null ? [] : [seenKey])].filter(
        (key) => !evictedHeldKeys.includes(key)
      )
      deps.file.write(
        JSON.stringify({
          reports: kept,
          seen: seen.slice(-MAX_SEEN),
          awaitingNativeEcho
        } satisfies CrashFile)
      )
      // The process is ending after any other crash; it is offered at the next launch.
      if (isContainedMobileCrash(report) && !report.held) {
        for (const listener of listeners) {
          listener(report)
        }
      }
      return report
    },
    pending: () => read().reports.filter((report) => report.status === 'pending' && !report.held),
    settleHeld(offer) {
      const file = read()
      const now = (deps.now?.() ?? new Date()).getTime()
      const held = file.reports.filter((report) => report.held)
      if (held.length === 0) {
        return
      }
      // Only the fault that just failed is offered; every other hold is one its page recovered from.
      const failed = held.find((report) => seenKeyOf(report) === lastHeldKey)
      const offered =
        offer && failed && now - Date.parse(failed.createdAt) < HELD_OFFER_WINDOW_MS ? [failed] : []
      const forgotten = held.filter((report) => !offered.includes(report))
      const forgottenKeys = forgotten.map(seenKeyOf)
      for (const report of offered) {
        delete report.held
      }
      deps.file.write(
        JSON.stringify({
          ...file,
          reports: file.reports.filter((report) => !forgotten.includes(report)),
          seen: file.seen.filter((key) => !forgottenKeys.includes(key))
        } satisfies CrashFile)
      )
      for (const report of offered) {
        for (const listener of listeners) {
          listener(report)
        }
      }
    },
    dismiss: (id) => setStatus(id, 'dismissed'),
    markSent: (id) => setStatus(id, 'sent'),
    takeNativeEcho(match) {
      try {
        const file = read()
        const echo = file.awaitingNativeEcho.findIndex(
          ({ at, build }) =>
            at >= match.from &&
            at <= match.to &&
            (build === null ||
              match.build === undefined ||
              build === match.build ||
              // A caller sure only of the build number passes that alone.
              build.endsWith(` ${match.build}`))
        )
        if (echo === -1) {
          return false
        }
        deps.file.write(
          JSON.stringify({
            ...file,
            awaitingNativeEcho: file.awaitingNativeEcho.filter((_marker, index) => index !== echo)
          })
        )
        return true
      } catch {
        // Unread, the native crash is offered as its own report: a repeat, never a loss.
        return false
      }
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
}
