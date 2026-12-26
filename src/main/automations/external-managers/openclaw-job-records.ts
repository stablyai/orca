import type {
  ExternalAutomationJob,
  ExternalAutomationProvider,
  ExternalAutomationRun,
  ExternalAutomationRunStatus
} from '../../../shared/automations/external/external-automation'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import { isPlainRecord } from '../../../shared/validation/plain-record'

type ExternalJobRecord = Record<string, unknown>

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function formatDurationMs(value: unknown): string {
  const ms = asNumber(value)
  if (!ms) {
    return '?'
  }
  if (ms % 86_400_000 === 0) {
    return `${ms / 86_400_000}d`
  }
  if (ms % 3_600_000 === 0) {
    return `${ms / 3_600_000}h`
  }
  if (ms % 60_000 === 0) {
    return `${ms / 60_000}m`
  }
  if (ms % 1000 === 0) {
    return `${ms / 1000}s`
  }
  return `${ms}ms`
}

function isoFromMs(value: unknown): string | null {
  const ms = asNumber(value)
  if (!ms) {
    return null
  }
  const date = new Date(ms)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function asExternalRunStatus(value: unknown): ExternalAutomationRunStatus {
  return value === 'completed' || value === 'failed' || value === 'unknown' ? value : 'unknown'
}

function mapExternalRuns({
  managerId,
  provider,
  jobId,
  rawRuns
}: {
  managerId: string
  provider: ExternalAutomationProvider
  jobId: string
  rawRuns: unknown
}): ExternalAutomationRun[] {
  if (!Array.isArray(rawRuns)) {
    return []
  }
  return rawRuns
    .filter(isPlainRecord)
    .map((run, index) => {
      const runAt = asString(run.run_at) ?? asString(run.runAt)
      const id = asString(run.id) ?? `${jobId}:${runAt ?? index}`
      const mapped: ExternalAutomationRun = {
        id,
        managerId,
        provider,
        jobId: asString(run.job_id) ?? asString(run.jobId) ?? jobId,
        runAt,
        status: asExternalRunStatus(run.status),
        outputPreview: asString(run.output_preview) ?? asString(run.outputPreview),
        outputContent: asString(run.output_content) ?? asString(run.outputContent),
        error: asString(run.error),
        outputPath: asString(run.output_path) ?? asString(run.outputPath)
      }
      return { run: mapped, time: runAt ? Date.parse(runAt) : Number.NaN }
    })
    .sort((a, b) => {
      const aHasTime = Number.isFinite(a.time)
      const bHasTime = Number.isFinite(b.time)
      if (aHasTime !== bHasTime) {
        return aHasTime ? -1 : 1
      }
      if (aHasTime && b.time !== a.time) {
        return b.time - a.time
      }
      return b.run.id.localeCompare(a.run.id)
    })
    .map(({ run }) => run)
}

function openClawScheduleDisplay(job: ExternalJobRecord): string {
  const schedule = job.schedule
  if (!isPlainRecord(schedule)) {
    return asString(schedule) ?? '?'
  }
  const kind = asString(schedule.kind)
  if (kind === 'at') {
    return `at ${asString(schedule.at) ?? '?'}`
  }
  if (kind === 'every') {
    return `every ${formatDurationMs(schedule.everyMs)}`
  }
  if (kind === 'cron') {
    const expr = asString(schedule.expr) ?? asString(schedule.cron) ?? '?'
    const tz = asString(schedule.tz)
    return tz ? `cron ${expr} @ ${tz}` : `cron ${expr}`
  }
  return kind ?? '?'
}

function openClawRawSchedule(job: ExternalJobRecord): string | null {
  const schedule = job.schedule
  if (!isPlainRecord(schedule)) {
    return asString(schedule)
  }
  return asString(schedule.expr) ?? asString(schedule.cron) ?? null
}

function openClawPrompt(job: ExternalJobRecord): string {
  const payload = job.payload
  if (!isPlainRecord(payload)) {
    return ''
  }
  return asString(payload.message) ?? asString(payload.text) ?? ''
}

export function mapOpenClawJobs(managerId: string, rawJobs: unknown): ExternalAutomationJob[] {
  const jobs = Array.isArray(rawJobs)
    ? rawJobs
    : isPlainRecord(rawJobs) && Array.isArray(rawJobs.jobs)
      ? rawJobs.jobs
      : []
  return jobs.filter(isPlainRecord).map((job) => {
    const id = asString(job.id) ?? 'unknown'
    const enabled = job.enabled !== false
    const state = isPlainRecord(job.state) ? job.state : {}
    const prompt = openClawPrompt(job)
    const preview = prompt.length > 120 ? `${sliceAtCodeUnitLimit(prompt, 117)}...` : prompt
    const lastStatus = asString(state.lastRunStatus) ?? asString(state.lastStatus)
    return {
      id,
      managerId,
      provider: 'openclaw',
      name: (asString(job.name) ?? preview) || id,
      schedule: openClawScheduleDisplay(job),
      rawSchedule: openClawRawSchedule(job),
      enabled,
      state: !enabled
        ? 'disabled'
        : asNumber(state.runningAtMs)
          ? 'running'
          : (lastStatus ?? 'idle'),
      prompt: prompt || null,
      promptPreview: preview,
      nextRunAt: isoFromMs(state.nextRunAtMs),
      lastRunAt: isoFromMs(state.lastRunAtMs),
      lastStatus,
      lastError: asString(state.lastError) ?? asString(state.lastDeliveryError),
      workdir: null,
      runCount: asNumber(job.run_count) ?? (Array.isArray(job.runs) ? job.runs.length : 0),
      runs: mapExternalRuns({
        managerId,
        provider: 'openclaw',
        jobId: id,
        rawRuns: job.runs
      })
    }
  })
}
