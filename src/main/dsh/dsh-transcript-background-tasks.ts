import {
  formatDshJobReport,
  isDshShellToolName,
  mapDshJobKind,
  mapDshJobState,
  parseJsonObjectIfText,
  type DshParsedJobUpdate
} from '#shared/dsh-background-job-state'
import {
  parseDshCompletionNoticeText,
  parseDshJobKillResult,
  parseDshJobListResult,
  parseDshJobOutputResult,
  parseDshShellBackgroundStart
} from '#shared/dsh-background-jobs'
import {
  backgroundTaskJournalBody,
  canReplaceBackgroundTaskState,
  isSettledBackgroundTaskState
} from '#shared/native-chat/input/task-lists/native-chat-background-task-row'
import type {
  NativeChatBackgroundTaskBlock,
  NativeChatMessage
} from '#shared/native-chat/native-chat-types'
import { isRecord } from '#shared/validation/record'
import { decodeDshTranscriptEvent } from './dsh-session-transcript'

type TranscriptDerivedWindow = {
  insert: (recordId: string, message: NativeChatMessage) => void
  updateInPlace: (recordId: string, message: NativeChatMessage) => boolean
}

const MAX_PENDING_TOOL_CALLS = 64
const MAX_TRACKED_JOBS = 256
const MAX_STORED_INPUT_FIELD_CHARS = 2_048

type TrackedCall = {
  name: string
  input: Record<string, unknown>
}

type TrackedJob = {
  block: NativeChatBackgroundTaskBlock
  observedAt: number | undefined
}

function isRelevantJobToolName(name: string): boolean {
  const lower = name.trim().toLowerCase()
  return (
    isDshShellToolName(lower) ||
    lower === 'job_output' ||
    lower === 'job_list' ||
    lower === 'job_kill'
  )
}

function boundShortString(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  return value.length <= MAX_STORED_INPUT_FIELD_CHARS
    ? value
    : value.slice(0, MAX_STORED_INPUT_FIELD_CHARS)
}

function compactJobToolInput(toolName: string, rawInput: string): Record<string, unknown> {
  const lower = toolName.trim().toLowerCase()
  if (lower === 'job_list') {
    return {}
  }
  const parsed = parseJsonObjectIfText(rawInput)
  if (!isRecord(parsed)) {
    return {}
  }
  if (isDshShellToolName(lower)) {
    const command = boundShortString(parsed.command)
    const description = boundShortString(parsed.description)
    return {
      ...(command !== undefined ? { command } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(typeof parsed.run_in_background === 'boolean'
        ? { run_in_background: parsed.run_in_background }
        : {}),
      ...(typeof parsed.runInBackground === 'boolean'
        ? { runInBackground: parsed.runInBackground }
        : {})
    }
  }
  const jobId = boundShortString(parsed.job_id ?? parsed.jobId)
  const reason = boundShortString(parsed.reason)
  return {
    ...(jobId !== undefined ? { job_id: jobId } : {}),
    ...(reason !== undefined ? { reason } : {})
  }
}

function backgroundTaskMessage(
  block: NativeChatBackgroundTaskBlock,
  observedAt: number | undefined
): NativeChatMessage {
  return {
    id: `background-task:${block.taskId}`,
    role: 'system',
    timestamp: observedAt ?? null,
    source: 'transcript',
    blocks: backgroundTaskJournalBody(block).blocks
  }
}

function setBoundedEntry<K, V>(map: Map<K, V>, key: K, value: V, maxEntries: number): void {
  map.delete(key)
  while (map.size >= maxEntries) {
    const oldest = map.keys().next().value
    if (oldest === undefined) {
      break
    }
    map.delete(oldest)
  }
  map.set(key, value)
}

/** Projects DSH background job lifecycle events in launch order inside the bounded import window. */
export function createDshTranscriptBackgroundTaskTracker() {
  const calls = new Map<string, TrackedCall>()
  const jobs = new Map<string, TrackedJob>()

  const applyUpdate = (
    update: DshParsedJobUpdate,
    observedAt: number | undefined,
    window: TranscriptDerivedWindow,
    parentToolUseId?: string
  ): void => {
    const existing = jobs.get(update.taskId)
    if (update.knownOnly && !existing) {
      return
    }
    const previous = existing?.block
    if (
      previous &&
      previous.state !== update.state &&
      !canReplaceBackgroundTaskState(previous.state, update.state)
    ) {
      return
    }
    const settled = isSettledBackgroundTaskState(update.state)
    const {
      fallbackLabel,
      fallbackKind,
      knownOnly: _knownOnly,
      startedAt,
      settledAt,
      ...fields
    } = update
    const nextStartedAt =
      !settled && previous?.startedAt !== undefined
        ? previous.startedAt
        : (startedAt ?? previous?.startedAt)
    const keepPriorSettledAt =
      settled &&
      previous !== undefined &&
      isSettledBackgroundTaskState(previous.state) &&
      previous.state !== 'unverifiable' &&
      previous.settledAt !== undefined
    const nextSettledAt = settled
      ? keepPriorSettledAt
        ? previous.settledAt
        : (settledAt ?? previous?.settledAt ?? observedAt)
      : undefined
    const block: NativeChatBackgroundTaskBlock = {
      type: 'background-task',
      ...previous,
      ...fields,
      taskId: update.taskId,
      ...(parentToolUseId !== undefined && previous?.parentToolUseId === undefined
        ? { parentToolUseId }
        : {}),
      ...(nextStartedAt === undefined ? {} : { startedAt: nextStartedAt }),
      ...(nextSettledAt === undefined ? {} : { settledAt: nextSettledAt }),
      kind: update.kind ?? previous?.kind ?? fallbackKind ?? 'unknown',
      label: update.label ?? previous?.label ?? fallbackLabel ?? update.taskId,
      state: update.state
    }
    const recordId = `background-task:${block.taskId}`
    const rowObservedAt = existing?.observedAt ?? observedAt
    const message = backgroundTaskMessage(block, rowObservedAt)
    if (!existing) {
      setBoundedEntry(jobs, update.taskId, { block, observedAt: rowObservedAt }, MAX_TRACKED_JOBS)
      window.insert(recordId, message)
      return
    }
    // Preserve launch position and drop evicted jobs instead of resurrecting past retainedBytes.
    if (!window.updateInPlace(recordId, message)) {
      jobs.delete(update.taskId)
      return
    }
    jobs.set(update.taskId, { block, observedAt: rowObservedAt })
  }

  const onLine = (line: string, fallbackId: string, window: TranscriptDerivedWindow): void => {
    const event = decodeDshTranscriptEvent(line, fallbackId)
    if (!event || event.kind === 'header') {
      return
    }
    const at = event.timestamp ?? undefined
    if (event.kind === 'tool-call') {
      if (!isRelevantJobToolName(event.name)) {
        return
      }
      setBoundedEntry(
        calls,
        event.scopedCallId,
        { name: event.name, input: compactJobToolInput(event.name, event.input) },
        MAX_PENDING_TOOL_CALLS
      )
      return
    }
    if (event.kind === 'tool-result') {
      const call = calls.get(event.scopedCallId)
      if (!call) {
        return
      }
      calls.delete(event.scopedCallId)
      if (event.isError) {
        return
      }
      const lower = call.name.trim().toLowerCase()
      if (isDshShellToolName(lower)) {
        const started = parseDshShellBackgroundStart(lower, call.input, event.output, undefined, at)
        if (started) {
          applyUpdate(started, at, window, event.scopedCallId)
        }
        return
      }
      if (lower === 'job_output') {
        const output = parseDshJobOutputResult(call.input, event.output, undefined, at)
        if (output) {
          applyUpdate(output, at, window)
        }
        return
      }
      if (lower === 'job_list') {
        for (const listed of parseDshJobListResult(event.output, undefined, at)) {
          applyUpdate(listed, at, window)
        }
        return
      }
      if (lower === 'job_kill') {
        const killed = parseDshJobKillResult(call.input, event.output, undefined, at)
        if (killed) {
          applyUpdate(killed, at, window)
        }
      }
      return
    }
    if (event.kind === 'job-settled') {
      const state = mapDshJobState(event.status, event.detail ?? undefined)
      if (!state) {
        return
      }
      applyUpdate(
        {
          taskId: event.jobId,
          state,
          ...(event.jobKind ? { kind: mapDshJobKind(event.jobKind) } : { fallbackKind: 'command' }),
          ...(event.label ? { fallbackLabel: event.label } : {}),
          ...(event.startedAt === null ? {} : { startedAt: event.startedAt }),
          ...(event.finishedAt === null
            ? at === undefined
              ? {}
              : { settledAt: at }
            : { settledAt: event.finishedAt }),
          knownOnly: true,
          ...formatDshJobReport({ state, detail: event.detail ?? undefined })
        },
        event.finishedAt ?? at,
        window
      )
      return
    }
    if (event.kind === 'job-notice') {
      const noticed = parseDshCompletionNoticeText(event.text, at)
      if (noticed) {
        applyUpdate({ ...noticed, knownOnly: true }, at, window)
      }
    }
  }

  /** Imported historical jobs cannot still be alive in-process; settle unfinished retained rows as unverifiable. */
  const finalize = (window: Pick<TranscriptDerivedWindow, 'updateInPlace'>): void => {
    for (const { block, observedAt } of jobs.values()) {
      if (isSettledBackgroundTaskState(block.state)) {
        continue
      }
      const finalized: NativeChatBackgroundTaskBlock = {
        ...block,
        state: 'unverifiable'
      }
      window.updateInPlace(
        `background-task:${finalized.taskId}`,
        backgroundTaskMessage(finalized, observedAt)
      )
    }
  }

  return { onLine, finalize }
}
