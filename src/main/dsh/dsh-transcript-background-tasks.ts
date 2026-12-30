import {
  formatDshJobReport,
  isDshShellToolName,
  mapDshJobKind,
  mapDshJobState,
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
import type { NativeChatBackgroundTaskBlock } from '#shared/native-chat/native-chat-types'
import type { JournalReplacementItem } from '../native-chat/agent-session-journal/context-epochs/journal-epoch-replacement'
import { decodeDshTranscriptEvent } from './dsh-session-transcript'

type TrackedCall = {
  name: string
  input: string
}

type TrackedJob = {
  block: NativeChatBackgroundTaskBlock
  observedAt: number | undefined
}

/** Projects DSH background job lifecycle events across a persisted transcript into durable journal rows. */
export function createDshTranscriptBackgroundTaskTracker(sessionId: string) {
  const calls = new Map<string, TrackedCall>()
  const jobs = new Map<string, TrackedJob>()

  const applyUpdate = (
    update: DshParsedJobUpdate,
    observedAt: number | undefined,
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
    const block: NativeChatBackgroundTaskBlock = {
      type: 'background-task',
      ...previous,
      ...fields,
      taskId: update.taskId,
      ...(parentToolUseId !== undefined && previous?.parentToolUseId === undefined
        ? { parentToolUseId }
        : {}),
      ...(nextStartedAt === undefined ? {} : { startedAt: nextStartedAt }),
      ...(settled && (settledAt !== undefined || observedAt !== undefined)
        ? { settledAt: settledAt ?? observedAt }
        : {}),
      kind: update.kind ?? previous?.kind ?? fallbackKind ?? 'unknown',
      label: update.label ?? previous?.label ?? fallbackLabel ?? update.taskId,
      state: update.state
    }
    jobs.set(update.taskId, {
      block,
      observedAt: observedAt ?? existing?.observedAt
    })
  }

  const observeLine = (line: string, fallbackId: string): void => {
    const event = decodeDshTranscriptEvent(line, fallbackId)
    if (!event || event.kind === 'header') {
      return
    }
    const at = event.timestamp ?? undefined
    if (event.kind === 'tool-call') {
      calls.set(event.callId, { name: event.name, input: event.input })
      return
    }
    if (event.kind === 'tool-result') {
      const call = calls.get(event.callId)
      if (!call || event.isError) {
        return
      }
      const lower = call.name.trim().toLowerCase()
      if (isDshShellToolName(lower)) {
        const started = parseDshShellBackgroundStart(lower, call.input, event.output, undefined, at)
        if (started) {
          applyUpdate(started, at, event.callId)
        }
        return
      }
      if (lower === 'job_output') {
        const output = parseDshJobOutputResult(call.input, event.output, undefined, at)
        if (output) {
          applyUpdate(output, at)
        }
        return
      }
      if (lower === 'job_list') {
        for (const listed of parseDshJobListResult(event.output, undefined, at)) {
          applyUpdate(listed, at)
        }
        return
      }
      if (lower === 'job_kill') {
        const killed = parseDshJobKillResult(call.input, event.output, undefined, at)
        if (killed) {
          applyUpdate(killed, at)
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
        event.finishedAt ?? at
      )
      return
    }
    if (event.kind === 'job-notice') {
      const noticed = parseDshCompletionNoticeText(event.text, at)
      if (noticed) {
        applyUpdate({ ...noticed, knownOnly: true }, at)
      }
    }
  }

  /** Imported historical jobs cannot still be alive in-process; settle any unfinished rows as unverifiable. */
  const buildItems = (): JournalReplacementItem[] =>
    [...jobs.values()].map(({ block, observedAt }) => {
      const finalized: NativeChatBackgroundTaskBlock = isSettledBackgroundTaskState(block.state)
        ? block
        : {
            ...block,
            state: 'unverifiable'
          }
      return {
        identity: {
          provider: 'legacy',
          agent: 'dsh',
          sessionId,
          recordId: `background-task:${finalized.taskId}`
        },
        body: backgroundTaskJournalBody(finalized),
        observedAt,
        ownerFence: 0
      }
    })

  return { observeLine, buildItems }
}
