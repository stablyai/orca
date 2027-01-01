import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { app } from 'electron'
import { grantDirAclAsync } from '../../windows/windows-directory-acl'
import { isPermissionError } from '../../filesystem/permission-errors'
import { getMainProcessLifecycleIdentity } from '../process-exits/main-process-lifecycle-identity'
import {
  formatCrashReportText,
  type CrashReportCreateInput,
  type CrashReportRecord,
  type CrashReportStatus
} from '#shared/crash-reporting/crash-reporting'
import { sanitizeCrashReportBreadcrumbs } from '#shared/crash-reporting/crash-breadcrumb-redaction'
import { sanitizeCrashReportDetails } from '#shared/crash-reporting/crash-report-redaction'

const MAX_REPORTS = 5
const RELATED_CRASH_WINDOW_MS = 5_000
const WINDOWS_FILE_OPERATION_RETRY_DELAYS_MS = [50, 100, 150, 200, 250]

type CrashReportFile = {
  reports: CrashReportRecord[]
}

function isRelatedCrashEvent(anchor: CrashReportRecord, candidate: CrashReportRecord): boolean {
  if (anchor.id === candidate.id || candidate.status !== 'pending') {
    return false
  }
  const anchorTime = Date.parse(anchor.createdAt)
  const candidateTime = Date.parse(candidate.createdAt)
  if (!Number.isFinite(anchorTime) || !Number.isFinite(candidateTime)) {
    return false
  }
  return (
    Math.abs(anchorTime - candidateTime) <= RELATED_CRASH_WINDOW_MS &&
    anchor.reason === candidate.reason &&
    anchor.exitCode === candidate.exitCode &&
    anchor.appVersion === candidate.appVersion &&
    anchor.platform === candidate.platform
  )
}

function isRetryableWindowsFileOperationError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code
  return code === 'EPERM' || code === 'EACCES' || code === 'EBUSY'
}

async function wait(delayMs: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, delayMs))
}

async function runCrashReportFileOperationWithWindowsRecovery<T>(
  directory: string,
  operation: () => Promise<T>
): Promise<T> {
  let repairedAcl = false
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation()
    } catch (error) {
      if (
        process.platform !== 'win32' ||
        !isRetryableWindowsFileOperationError(error) ||
        attempt >= WINDOWS_FILE_OPERATION_RETRY_DELAYS_MS.length
      ) {
        throw error
      }
      if (!repairedAcl && isPermissionError(error)) {
        repairedAcl = true
        try {
          // Chromium can reset userData ACLs; repair them for both capture and prompt recovery.
          await grantDirAclAsync(directory)
        } catch {
          // The bounded retry below still handles transient file locks.
        }
      }
      await wait(WINDOWS_FILE_OPERATION_RETRY_DELAYS_MS[attempt])
    }
  }
}

export class CrashReportStore {
  private writeChain = Promise.resolve()

  constructor(private readonly filePath: string) {}

  static fromUserData(userDataPath = app.getPath('userData')): CrashReportStore {
    return new CrashReportStore(path.join(userDataPath, 'crash-reports.json'))
  }

  async record(input: CrashReportCreateInput): Promise<CrashReportRecord> {
    return this.withWrite(async (reports) => {
      const report = this.createRecord(input)
      return {
        reports: [report, ...reports].slice(0, MAX_REPORTS),
        result: report
      }
    })
  }

  async importHangReport(input: CrashReportCreateInput): Promise<CrashReportRecord | null> {
    return this.withWrite(async (reports) => {
      const existing = reports.find(
        (report) =>
          report.reason === 'main-thread-hang' &&
          report.details.captureId === input.details.captureId
      )
      if (existing) {
        return { reports, result: existing }
      }
      if (
        reports.some(
          (report) => report.status === 'pending' && report.reason !== 'main-thread-hang'
        )
      ) {
        return { reports, result: null }
      }
      const report: CrashReportRecord = { ...this.createRecord(input), status: 'dismissed' }
      return { reports: [report, ...reports].slice(0, MAX_REPORTS), result: report }
    })
  }

  private createRecord(input: CrashReportCreateInput): CrashReportRecord {
    return {
      ...input,
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      status: 'pending',
      details: sanitizeCrashReportDetails(input.details),
      breadcrumbs: sanitizeCrashReportBreadcrumbs(input.breadcrumbs)?.map(
        ({ origin: _origin, ...breadcrumb }) => breadcrumb
      )
    }
  }

  /** Crashpad may finish writing after process-gone; merge its signature into the existing report. */
  async attachDetails(
    id: string,
    extraDetails: Record<string, unknown>
  ): Promise<CrashReportRecord | null> {
    return this.withWrite(async (reports) => {
      let result: CrashReportRecord | null = null
      const nextReports = reports.map((report) => {
        if (report.id !== id) {
          return report
        }
        result = {
          ...report,
          details: { ...report.details, ...sanitizeCrashReportDetails(extraDetails) }
        }
        return result
      })
      return { reports: result ? nextReports : reports, result }
    })
  }

  async getLatestPending(): Promise<CrashReportRecord | null> {
    const reports = await this.readReports()
    return reports.find((report) => report.status === 'pending') ?? null
  }

  async listRecent(): Promise<CrashReportRecord[]> {
    if (process.platform !== 'win32') {
      return this.readReports()
    }
    return this.withWrite(async (reports) => {
      if (!reports.some((report) => report.details?.processGoneSpanId)) {
        return { reports, result: reports }
      }
      const { findAbruptExitReports } = await import('./windows-abrupt-exit')
      const matches = await findAbruptExitReports(
        reports,
        getMainProcessLifecycleIdentity().mainProcessLaunchId,
        path.join(path.dirname(this.filePath), 'logs', 'main.trace.ndjson')
      )
      if (!matches.length) {
        return { reports, result: reports }
      }
      const updated = reports.map((report) =>
        matches.includes(report)
          ? { ...report, details: { ...report.details, mainProcessDiedAbruptly: true } }
          : report
      )
      return { reports: updated, result: updated }
    }).catch(() => this.readReports())
  }

  async markSent(id: string): Promise<CrashReportRecord | null> {
    return this.transitionPending(id, 'sent')
  }

  async markDismissedSent(id: string): Promise<CrashReportRecord | null> {
    return this.transitionStatus(id, 'dismissed', 'sent')
  }

  async dismiss(id: string): Promise<CrashReportRecord | null> {
    return this.transitionPending(id, 'dismissed')
  }

  async formatDiagnosticText(id: string, notes?: string): Promise<string | null> {
    const reports = await this.readReports()
    const report = reports.find((candidate) => candidate.id === id)
    return report ? formatCrashReportText(report, notes) : null
  }

  async getById(id: string): Promise<CrashReportRecord | null> {
    const reports = await this.readReports()
    return reports.find((report) => report.id === id) ?? null
  }

  private async transitionPending(
    id: string,
    status: Exclude<CrashReportStatus, 'pending'>
  ): Promise<CrashReportRecord | null> {
    return this.transitionStatus(id, 'pending', status)
  }

  private async transitionStatus(
    id: string,
    from: CrashReportStatus,
    status: Exclude<CrashReportStatus, 'pending'>
  ): Promise<CrashReportRecord | null> {
    return this.withWrite(async (reports) => {
      const anchor = reports.find((report) => report.id === id)
      if (!anchor || anchor.status !== from) {
        return { reports, result: anchor ?? null }
      }
      let result: CrashReportRecord | null = null
      const nextReports = reports.map((report) => {
        if (report.id !== id) {
          // Dismiss related exit-burst records so handling one crash does not reopen sibling prompts.
          if (isRelatedCrashEvent(anchor, report)) {
            return { ...report, status: 'dismissed' as const }
          }
          return report
        }
        result = { ...report, status }
        return result
      })
      return { reports: nextReports, result }
    })
  }

  private async withWrite<T>(
    mutate: (reports: CrashReportRecord[]) => Promise<{ reports: CrashReportRecord[]; result: T }>
  ): Promise<T> {
    const run = this.writeChain.then(async () => {
      // Reading directly avoids waiting on the write chain this callback already owns.
      const reports = await this.readReportsFromDisk()
      const { reports: nextReports, result } = await mutate(reports)
      if (nextReports !== reports) {
        await this.writeReports(nextReports)
      }
      return result
    })
    this.writeChain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async readReports(): Promise<CrashReportRecord[]> {
    // Recovery may query before capture finishes; wait until the crash write is visible.
    await this.writeChain
    return this.readReportsFromDisk()
  }

  private async readReportsFromDisk(): Promise<CrashReportRecord[]> {
    try {
      const raw = await runCrashReportFileOperationWithWindowsRecovery(
        path.dirname(this.filePath),
        () => fs.readFile(this.filePath, 'utf8')
      )
      const parsed = JSON.parse(raw) as Partial<CrashReportFile>
      return Array.isArray(parsed.reports) ? parsed.reports.slice(0, MAX_REPORTS) : []
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn('[crash-reporting] Failed to read crash reports:', error)
      }
      return []
    }
  }

  private async writeReports(reports: CrashReportRecord[]): Promise<void> {
    const directory = path.dirname(this.filePath)
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.${crypto.randomUUID()}.tmp`
    try {
      await runCrashReportFileOperationWithWindowsRecovery(directory, async () => {
        await fs.mkdir(directory, { recursive: true })
        await fs.writeFile(tmpPath, `${JSON.stringify({ reports }, null, 2)}${os.EOL}`, 'utf8')
        await fs.rename(tmpPath, this.filePath)
      })
    } finally {
      // Failed writes and renames must not accumulate orphaned report temp files.
      await fs.rm(tmpPath, { force: true }).catch(() => {})
    }
  }
}
