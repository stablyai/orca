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
const MAX_STORED_INPUT_FIELD_CHARS = 2_048
const BACKGROUND_TASK_RECORD_PREFIX = 'background-task:'

type TrackedCall = {
  name: string
  input: Record<string, unknown>
}

type OpenRegisteredJob = {
  jobId: string
  jobKind: string | null
  label: string | null
  startedAt: number | null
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
    id: `${BACKGROUND_TASK_RECORD_PREFIX}${block.taskId}`,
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

function promotedUpdateFromRegistered(
  registered: OpenRegisteredJob,
  toolName: string,
  input: Record<string, unknown>,
  at: number | undefined
): DshParsedJobUpdate {
  const description = typeof input.description === 'string' ? input.description.trim() : undefined
  const command = typeof input.command === 'string' ? input.command.trim() : undefined
  const fallbackLabel = registered.label?.trim() || command
  return {
    taskId: registered.jobId,
    state: 'working',
    kind: mapDshJobKind(registered.jobKind ?? toolName),
    ...(description ? { label: description } : fallbackLabel ? { fallbackLabel } : {}),
    ...(registered.startedAt !== null
      ? { startedAt: registered.startedAt }
      : at !== undefined
        ? { startedAt: at }
        : {})
  }
}

function buildNextBackgroundTaskBlock(
  previous: NativeChatBackgroundTaskBlock | undefined,
  update: DshParsedJobUpdate,
  observedAt: number | undefined,
  parentToolUseId?: string
): NativeChatBackgroundTaskBlock {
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
  return {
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
}

function recordOpenRegisteredJob(
  openRegisteredByCallId: Map<string, OpenRegisteredJob>,
  openRegisteredCallByJobId: Map<string, string>,
  callId: string,
  entry: OpenRegisteredJob
): void {
  const previous = openRegisteredByCallId.get(callId)
  if (previous) {
    openRegisteredCallByJobId.delete(previous.jobId)
  }
  while (openRegisteredByCallId.size >= MAX_PENDING_TOOL_CALLS) {
    const oldestKey = openRegisteredByCallId.keys().next().value
    if (oldestKey === undefined) {
      break
    }
    const oldest = openRegisteredByCallId.get(oldestKey)
    openRegisteredByCallId.delete(oldestKey)
    if (oldest) {
      openRegisteredCallByJobId.delete(oldest.jobId)
    }
  }
  openRegisteredByCallId.set(callId, entry)
  openRegisteredCallByJobId.set(entry.jobId, callId)
}

function parseDshToolResultUpdates(
  call: TrackedCall,
  output: string,
  scopedCallId: string,
  pendingReg: OpenRegisteredJob | undefined,
  at: number | undefined
): { updates: DshParsedJobUpdate[]; parentToolUseId?: string } {
  const lower = call.name.trim().toLowerCase()
  if (isDshShellToolName(lower)) {
    const started =
      parseDshShellBackgroundStart(lower, call.input, output, undefined, at) ??
      (pendingReg ? promotedUpdateFromRegistered(pendingReg, lower, call.input, at) : null)
    return started ? { updates: [started], parentToolUseId: scopedCallId } : { updates: [] }
  }
  if (lower === 'job_output') {
    const parsed = parseDshJobOutputResult(call.input, output, undefined, at)
    return parsed ? { updates: [parsed] } : { updates: [] }
  }
  if (lower === 'job_list') {
    return { updates: parseDshJobListResult(output, undefined, at) }
  }
  if (lower === 'job_kill') {
    const killed = parseDshJobKillResult(call.input, output, undefined, at)
    return killed ? { updates: [killed] } : { updates: [] }
  }
  return { updates: [] }
}

/** Projects DSH background job lifecycle events in launch order inside the bounded import window. */
export function createDshTranscriptBackgroundTaskTracker() {
  const calls = new Map<string, TrackedCall>()
  const openRegisteredByCallId = new Map<string, OpenRegisteredJob>()
  const openRegisteredCallByJobId = new Map<string, string>()
  // Retained 1:1 with derived rows in the newest-item window; pruned immediately via onEvict.
  const jobs = new Map<string, TrackedJob>()

  const dropRegisteredForJob = (jobId: string): void => {
    const callId = openRegisteredCallByJobId.get(jobId)
    if (callId !== undefined) {
      openRegisteredCallByJobId.delete(jobId)
      if (openRegisteredByCallId.get(callId)?.jobId === jobId) {
        openRegisteredByCallId.delete(callId)
      }
    }
  }

  const takeRegisteredForCall = (callId: string): OpenRegisteredJob | undefined => {
    const found = openRegisteredByCallId.get(callId)
    if (!found) {
      return undefined
    }
    openRegisteredByCallId.delete(callId)
    if (openRegisteredCallByJobId.get(found.jobId) === callId) {
      openRegisteredCallByJobId.delete(found.jobId)
    }
    return found
  }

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
    const block = buildNextBackgroundTaskBlock(previous, update, observedAt, parentToolUseId)
    const recordId = `${BACKGROUND_TASK_RECORD_PREFIX}${block.taskId}`
    const rowObservedAt = existing?.observedAt ?? observedAt
    const message = backgroundTaskMessage(block, rowObservedAt)
    if (!existing) {
      jobs.set(update.taskId, { block, observedAt: rowObservedAt })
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
    if (event.kind === 'job-registered') {
      if (event.callId) {
        recordOpenRegisteredJob(openRegisteredByCallId, openRegisteredCallByJobId, event.callId, {
          jobId: event.jobId,
          jobKind: event.jobKind,
          label: event.label,
          startedAt: event.startedAt
        })
      }
      return
    }
    if (event.kind === 'tool-result') {
      const call = calls.get(event.scopedCallId)
      const pendingReg = takeRegisteredForCall(event.callId)
      if (!call) {
        return
      }
      calls.delete(event.scopedCallId)
      if (event.isError) {
        return
      }
      const parsed = parseDshToolResultUpdates(
        call,
        event.output,
        event.scopedCallId,
        pendingReg,
        at
      )
      for (const update of parsed.updates) {
        applyUpdate(update, at, window, parsed.parentToolUseId)
      }
      return
    }
    if (event.kind === 'job-settled') {
      dropRegisteredForJob(event.jobId)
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

  const onEvict = (recordId: string): void => {
    if (recordId.startsWith(BACKGROUND_TASK_RECORD_PREFIX)) {
      jobs.delete(recordId.slice(BACKGROUND_TASK_RECORD_PREFIX.length))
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
        `${BACKGROUND_TASK_RECORD_PREFIX}${finalized.taskId}`,
        backgroundTaskMessage(finalized, observedAt)
      )
    }
  }

  return { onLine, onEvict, finalize }
}
