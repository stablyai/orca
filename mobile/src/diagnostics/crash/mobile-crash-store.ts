import { sanitizeCrashReportDetails } from '../../../../src/shared/crash-reporting/crash-report-redaction'
import {
  isContainedMobileCrash,
  mobileCrashBuild,
  mobileCrashSignature,
  type MobileCrashEnvironment,
  type MobileCrashReport,
  type MobileCrashReportInput
} from './mobile-crash-report'

const MAX_REPORTS = 5
const MAX_SEEN = 64
// iOS reports the abort that ends a fatal JS error as a native crash, at a later launch.
const NATIVE_ECHO_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

type CrashFile = {
  reports: MobileCrashReport[]
  /** Crashes already asked about, as "build signature", oldest first. */
  seen: string[]
  /** When each fatal JS error was saved whose native echo has not arrived yet. */
  awaitingNativeEcho: number[]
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
   * Ends every hold. With `offer`, the last held report to fault is offered if under two minutes old:
   * it is the fault that just failed. The rest recovered and are forgotten, so they are recorded afresh.
   */
  settleHeld: (offer: boolean) => void
  dismiss: (id: string) => void
  markSent: (id: string) => void
  /** True once per fatal JS error saved in the last week: the native crash being read is that error's own abort. */
  takeNativeEcho: () => boolean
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

export function createMobileCrashStore(deps: {
  file: MobileCrashStoreFile
  environment: () => MobileCrashEnvironment
  newId: () => string
  now?: () => Date
}): MobileCrashStore {
  const listeners = new Set<(report: MobileCrashReport) => void>()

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
          .filter((at): at is number => typeof at === 'number')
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
      // Even a repeat ends in an abort that iOS will report.
      const awaitingNativeEcho =
        report.reason === 'fatal-js-error'
          ? [...file.awaitingNativeEcho, Date.parse(report.createdAt)].slice(-MAX_REPORTS)
          : file.awaitingNativeEcho
      if (seenKey !== null && file.seen.includes(seenKey)) {
        // A fault repeating while its report is on hold is the one being decided on now.
        const onHold = file.reports.find((saved) => saved.held && seenKeyOf(saved) === seenKey)
        if (onHold) {
          onHold.createdAt = report.createdAt
        }
        // Moved to the front: the first held report is always the last to fault.
        const reports = onHold
          ? [onHold, ...file.reports.filter((saved) => saved !== onHold)]
          : file.reports
        if (onHold || awaitingNativeEcho !== file.awaitingNativeEcho) {
          deps.file.write(
            JSON.stringify({ ...file, reports, awaitingNativeEcho } satisfies CrashFile)
          )
        }
        return null
      }
      const kept = [report, ...file.reports].slice(0, MAX_REPORTS)
      // A held report pushed out was never offered; its fault must count as new if it returns.
      const evictedHeldKeys = file.reports
        .filter((saved) => saved.held && !kept.includes(saved))
        .map(seenKeyOf)
      const seen = file.seen.filter((key) => !evictedHeldKeys.includes(key))
      deps.file.write(
        JSON.stringify({
          reports: kept,
          seen: (seenKey === null ? seen : [...seen, seenKey]).slice(-MAX_SEEN),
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
      // Only the fault that just failed is offered: its repeat moved it first; earlier holds recovered.
      const latest = held[0]!
      const offered =
        offer && now - Date.parse(latest.createdAt) < HELD_OFFER_WINDOW_MS ? [latest] : []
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
    takeNativeEcho() {
      try {
        const file = read()
        const now = (deps.now?.() ?? new Date()).getTime()
        const waiting = file.awaitingNativeEcho.filter((at) => now - at < NATIVE_ECHO_WINDOW_MS)
        if (waiting.length === 0) {
          return false
        }
        deps.file.write(JSON.stringify({ ...file, awaitingNativeEcho: waiting.slice(1) }))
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
