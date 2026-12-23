import { open } from 'node:fs/promises'
import type { CrashReportRecord } from '../../../shared/crash-reporting/crash-reporting'
import {
  isWindowsRendererKill,
  MAIN_PROCESS_SURVIVAL_MS
} from '../process-exits/process-gone-classification'

const TRACE_BYTES = 512 * 1024

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function readTraceTail(filePath: string): Promise<{ lines: string[]; clipped: boolean }> {
  const file = await open(filePath, 'r')
  try {
    const { size } = await file.stat()
    const offset = Math.max(0, size - TRACE_BYTES)
    const buffer = Buffer.alloc(size - offset)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, offset)
    if (bytesRead !== buffer.length || buffer.at(-1) !== 10) {
      return { lines: [], clipped: false }
    }
    return {
      lines: buffer
        .toString('utf8')
        .split('\n')
        .slice(offset ? 1 : 0, -1),
      clipped: offset > 0
    }
  } finally {
    await file.close()
  }
}

// Only the incident and the next launch must fit in the tail of a long session.
export async function findAbruptExitReports(
  reports: CrashReportRecord[],
  currentLaunch: string,
  filePath: string
): Promise<CrashReportRecord[]> {
  const candidates = reports.filter((report) => {
    const { details } = report
    return (
      isWindowsRendererKill(report.platform, report) &&
      report.status !== 'sent' &&
      !details.mainProcessSurvived &&
      !details.mainProcessDiedAbruptly &&
      typeof details.mainProcessLaunchId === 'string' &&
      details.mainProcessLaunchId !== currentLaunch &&
      typeof details.processGoneSpanId === 'string' &&
      details.processGoneSpanId.length > 0
    )
  })
  if (!candidates.length) {
    return []
  }
  const matched: CrashReportRecord[] = []
  let sawCurrent = false
  let lastActivity = 0
  let recovered = false
  try {
    const { lines, clipped } = await readTraceTail(filePath)
    for (let i = lines.length - 1; i >= 0; i--) {
      const span: unknown = JSON.parse(lines[i])
      if (
        !isRecord(span) ||
        span.type !== 'effect-span' ||
        typeof span.name !== 'string' ||
        !isRecord(span.attributes) ||
        typeof span.endTimeUnixNano !== 'string'
      ) {
        return []
      }
      const attrs = span.attributes
      const name = span.name === 'crash.breadcrumb' && attrs['breadcrumb.name']
      const data = attrs['breadcrumb.data']
      if (span.name === 'crash.breadcrumb' && (typeof name !== 'string' || !isRecord(data))) {
        return []
      }
      const launch = isRecord(data) ? data.mainProcessLaunchId : undefined
      if (name === 'main_process_lifecycle_started') {
        if (sawCurrent) {
          return matched.filter((report) => report.details.mainProcessLaunchId === launch)
        }
        if (launch !== currentLaunch) {
          return []
        }
        sawCurrent = true
        continue
      }
      if (!sawCurrent) {
        continue
      }
      if (
        name === 'system_session_end' ||
        name === 'main_process_quit_committed' ||
        name === 'app_relaunch_requested' ||
        name === 'updater_quit_and_install_started'
      ) {
        return []
      }
      if (name === 'renderer_recovery_reload_loaded') {
        recovered = true
      }
      if (recovered) {
        continue
      }
      const time = Number(span.endTimeUnixNano) / 1e6
      if (!Number.isFinite(time)) {
        return []
      }
      lastActivity = Math.max(lastActivity, time)
      if (span.name === 'electron.process_gone' && lastActivity - time < MAIN_PROCESS_SURVIVAL_MS) {
        const report = candidates.find(
          ({ details }) =>
            details.processGoneSpanId === span.spanId &&
            details.mainProcessLaunchId === attrs['app.main_process.launch_id']
        )
        if (report) {
          matched.push(report)
        }
      }
    }
    // At actual file start a missing launch boundary can mean rotation.
    return clipped ? matched : []
  } catch {
    // Missing or incomplete diagnostics are inconclusive.
    return []
  }
}
