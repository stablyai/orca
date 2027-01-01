import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import {
  CHAT_MESSAGE_SEARCH_OUTCOMES,
  isSlowWorkspaceOpenBand,
  openPerformanceCountSchema,
  type OpenPerformanceCountInput,
  type OpenPerformanceCountKey,
  type OpenWorkspaceCountBucket
} from '#shared/telemetry/schemas/telemetry-open-performance-schemas'
import type { Store } from '../persistence/loading-store/store'
import { HEALTH_SAMPLE_RATE, isHealthSampled } from './event-sampling'

type SummaryRow = EventProps<'open_performance_summary'>
type SummarySession = {
  isEligible: () => boolean
  emit: (row: SummaryRow) => boolean
}

let session: SummarySession | null = null
let usageDay: string | null = null
let counts: Partial<Record<OpenPerformanceCountKey, number>> = {}
let workspaceCountBucket: OpenWorkspaceCountBucket | undefined
let seenChatLoad = false

const utcDayString = (now: number): string => new Date(now).toISOString().slice(0, 10)

export function bindOpenPerformanceSummary(
  store: Store,
  isTelemetryEnabled: () => boolean,
  track: (name: 'open_performance_summary', props: SummaryRow) => boolean
): void {
  session = {
    isEligible: () =>
      isTelemetryEnabled() && isHealthSampled(store.getSettings().telemetry?.installId),
    emit: (row) => track('open_performance_summary', row)
  }
}

export function clearOpenPerformanceSummary(): void {
  usageDay = null
  counts = {}
  workspaceCountBucket = undefined
}

export function resetOpenPerformanceSummary(): void {
  session = null
  seenChatLoad = false
  clearOpenPerformanceSummary()
}

function countKeyFor(
  input: Exclude<OpenPerformanceCountInput, { kind: 'chat_history' }>
): OpenPerformanceCountKey {
  if (input.kind === 'chat') {
    const key: OpenPerformanceCountKey = `${seenChatLoad ? 'chat_later' : 'chat_first'}_${input.band}`
    seenChatLoad = true
    return key
  }
  if (input.kind === 'chat_failed') {
    seenChatLoad = true
    return `chat_failed_${input.reason}`
  }
  if (input.kind === 'chat_failed_recovered') {
    return 'chat_failed_recovered'
  }
  if (input.kind === 'chat_fill') {
    return `chat_fill_${input.outcome}`
  }
  if (input.kind === 'workspace') {
    return `${input.first ? 'workspace_first' : 'workspace_repeat'}_${input.band}`
  }
  if (input.kind === 'workspace_failed') {
    return `workspace_failed_${input.reason}`
  }
  if (input.kind === 'host_folders') {
    return `host_folders_${input.band}`
  }
  return `host_folders_failed_${input.reason}`
}

/** Sends accumulated counts once; clears before sending so a repeat flush never duplicates. */
export function flushOpenPerformanceSummary(): boolean {
  if (usageDay === null) {
    return false
  }
  const day = usageDay
  const pending = counts
  const bucket = workspaceCountBucket
  usageDay = null
  counts = {}
  if (!session?.isEligible()) {
    workspaceCountBucket = undefined
    return false
  }
  return session.emit({
    usage_day: day,
    sample_rate: HEALTH_SAMPLE_RATE,
    ...(bucket ? { workspace_count_bucket: bucket } : {}),
    ...pending
  })
}

export function recordChatWriterReplacedReadOnly(): boolean {
  if (!session?.isEligible()) {
    clearOpenPerformanceSummary()
    return false
  }
  const day = utcDayString(Date.now())
  if (usageDay !== null && usageDay !== day) {
    flushOpenPerformanceSummary()
  }
  usageDay = day
  counts.chat_writer_replaced_readonly = (counts.chat_writer_replaced_readonly ?? 0) + 1
  return true
}

export function recordOpenPerformanceCount(payload: unknown): boolean {
  if (!session?.isEligible()) {
    clearOpenPerformanceSummary()
    return false
  }
  const parsed = openPerformanceCountSchema.safeParse(payload)
  if (!parsed.success) {
    return false
  }
  const day = utcDayString(Date.now())
  if (usageDay !== null && usageDay !== day) {
    flushOpenPerformanceSummary()
  }
  const data = parsed.data
  if (data.kind === 'chat_history') {
    // Rides on a summary the other counts send; leaving the day unset never sends one for this alone.
    const add = (key: OpenPerformanceCountKey, times = 1): void => {
      counts[key] = (counts[key] ?? 0) + times
    }
    if (data.shown) {
      add('chat_history_shown')
    }
    if (data.picked) {
      add(`chat_history_${data.picked}_picked`)
    }
    for (const outcome of CHAT_MESSAGE_SEARCH_OUTCOMES) {
      if (data.searches[outcome]) {
        add(`chat_messages_${outcome}`, data.searches[outcome])
      }
    }
    return true
  }
  const key = countKeyFor(data)
  usageDay = day
  counts[key] = (counts[key] ?? 0) + 1
  if (data.kind === 'workspace') {
    if (data.workspaceCountBucket) {
      workspaceCountBucket = data.workspaceCountBucket
    }
    if (!data.first && isSlowWorkspaceOpenBand(data.band)) {
      if (data.longTaskBand) {
        const taskKey = `workspace_repeat_slow_long_task_${data.longTaskBand}` as const
        counts[taskKey] = (counts[taskKey] ?? 0) + 1
      }
      if (data.recentFocus) {
        counts.workspace_repeat_slow_recent_focus =
          (counts.workspace_repeat_slow_recent_focus ?? 0) + 1
      }
    }
  }
  return true
}
