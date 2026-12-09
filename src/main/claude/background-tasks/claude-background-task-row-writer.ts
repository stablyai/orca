import {
  CLAUDE_BACKGROUND_TASK_SILENT_REFRESH_SUBTYPES,
  taskAliasId
} from './claude-background-task-frames'
import type { ClaudeTaskInvocations } from './claude-task-invocations'
import {
  canonicalClaudeBackgroundTaskId,
  claudeBackgroundTaskToolUseId
} from './claude-background-task-row-lifecycle'
import type { BoundedMap } from '../../../shared/collections/bounded-map'
import type { ClaudeSubagentIds } from '../subagents/claude-subagent-id-aliases'
import type { AgentJournalTurnScope } from '../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import type {
  StructuredAgentSessionEventSink,
  StructuredAgentSessionSinkAdmission
} from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { ClaudeBackgroundTaskRow } from './claude-background-task-row-lifecycle'
import { writeClaudeBackgroundTaskRow } from './claude-background-task-row-journal'

const MAX_PENDING_TASK_WRITES = 512

export class ClaudeBackgroundTaskRowWriter {
  private readonly pending = new Map<
    string,
    { id: string; row: ClaudeBackgroundTaskRow; lifecycle: boolean }
  >()

  constructor(
    private readonly sink: StructuredAgentSessionEventSink,
    private readonly turnScope: () => AgentJournalTurnScope,
    private readonly onPersistenceFailure?: (error: Error) => void
  ) {}

  write(
    id: string,
    row: ClaudeBackgroundTaskRow,
    beforeAppend?: () => void,
    lifecycle = false
  ): void {
    const admission = writeClaudeBackgroundTaskRow(
      this.sink,
      id,
      row,
      this.turnScope,
      beforeAppend,
      lifecycle
    )
    const key = JSON.stringify([id, row.toolUseId ?? null, row.generation])
    if (admission.accepted) {
      this.pending.delete(key)
    } else if (admission.reason === 'backpressure') {
      if (!this.pending.has(key) && this.pending.size >= MAX_PENDING_TASK_WRITES) {
        this.pending.clear()
        this.onPersistenceFailure?.(
          new Error('claude background task journal retry capacity exhausted')
        )
        return
      }
      this.pending.set(key, { id, row, lifecycle })
    } else if (admission.reason === 'failed') {
      this.onPersistenceFailure?.(new Error('claude background task journal sink failed'))
    }
  }

  /** Replays bounded row obligations before provider reading resumes. */
  retryPendingWrites(): StructuredAgentSessionSinkAdmission {
    for (const [key, pending] of this.pending) {
      const admission = writeClaudeBackgroundTaskRow(
        this.sink,
        pending.id,
        pending.row,
        this.turnScope,
        undefined,
        pending.lifecycle
      )
      if (!admission.accepted) {
        if (admission.reason !== 'backpressure') {
          this.pending.clear()
          if (admission.reason === 'failed') {
            this.onPersistenceFailure?.(new Error('claude background task journal sink failed'))
          }
        }
        return admission
      }
      this.pending.delete(key)
    }
    return { accepted: true }
  }

  settlePendingWrites(): void {
    for (const pending of this.pending.values()) {
      pending.lifecycle = true
    }
    this.retryPendingWrites()
  }

  dispose(): void {
    this.pending.clear()
  }
}

export function createClaudeBackgroundTaskTurnOpener(
  openOutputTurn:
    | ((frame: Record<string, unknown>, observedAt: number, origin?: string) => void)
    | undefined,
  invocations: ClaudeTaskInvocations
) {
  return (
    journaling: { frame: Record<string, unknown>; observedAt: number } | null,
    open: boolean,
    id: string | null,
    row?: ClaudeBackgroundTaskRow,
    origin?: string
  ): (() => void) => {
    const frame = journaling?.frame
    const invocation =
      row?.invocation ??
      (frame && id !== null
        ? (invocations.selection(frame, id)?.invocation ??
          invocations.get(id, claudeBackgroundTaskToolUseId(frame)))
        : undefined)
    return () => {
      // Task inventory from a known child cannot assert execution of the root.
      const subtype = frame?.subtype
      if (
        journaling &&
        open &&
        invocation?.parentTaskId === undefined &&
        (typeof subtype !== 'string' ||
          !CLAUDE_BACKGROUND_TASK_SILENT_REFRESH_SUBTYPES.has(subtype))
      ) {
        openOutputTurn?.(journaling.frame, journaling.observedAt, origin)
      }
    }
  }
}

const WORKER_START_WAKE_MARKER =
  'If this command finishes after this turn, Orca starts a later turn for it. That turn stays in Orca;'

/** True when a Bash command invokes `orca orchestration worker-start` (ignoring quoted args). */
export function isOrcaWorkerStartTool(name: unknown, input: unknown): boolean {
  const cmd =
    typeof name === 'string' &&
    name.toLowerCase() === 'bash' &&
    input !== null &&
    typeof input === 'object' &&
    'command' in input
      ? input.command
      : undefined
  if (typeof cmd !== 'string') {
    return false
  }
  const parts = cmd.match(/&&|\|\||[;\n|]|(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s"'&|;\n])+/g) ?? []
  for (let i = 0; i < parts.length;) {
    while (i < parts.length && /^(?:&&|\|\||[;\n|])$|^[A-Za-z_]\w*=/.test(parts[i]!)) {
      i += 1
    }
    const base =
      (parts[i] ?? '')
        .replace(/^['"]|['"]$/g, '')
        .split(/[\\/]/)
        .pop() ?? ''
    if (
      /^orca(?:-[a-z0-9-]+)?(?:\.exe)?$/i.test(base) &&
      parts[i + 1] === 'orchestration' &&
      parts[i + 2] === 'worker-start'
    ) {
      return true
    }
    while (i < parts.length && !/^(?:&&|\|\||[;\n|])$/.test(parts[i]!)) {
      i += 1
    }
  }
  return false
}

export function wakeClaudeTaskNotification(input: {
  message: Record<string, unknown>
  ids: ClaudeSubagentIds
  invocations: ClaudeTaskInvocations
  wakeFrames: BoundedMap<string, true>
  isForwardedParentTool: (toolUseId: string) => boolean
  open: (id: string | null, origin?: string) => void
  resolveOrigin?: (taskId: string, toolUseId?: string) => string | undefined
}): void {
  const { message, invocations, wakeFrames } = input
  const frameId = typeof message.uuid === 'string' ? message.uuid : undefined
  if (
    message.type !== 'system' ||
    message.subtype !== 'task_notification' ||
    (frameId && wakeFrames.has(frameId))
  ) {
    return
  }
  const id = canonicalClaudeBackgroundTaskId(message, input.ids)
  const toolUseId =
    taskAliasId(message.tool_use_id) ??
    (id !== null ? (invocations.get(id)?.toolUseId ?? invocations.savedLaunch(id)) : undefined)
  const isWakeNote = [message.summary, message.result].some(
    (v) => typeof v === 'string' && v.includes(WORKER_START_WAKE_MARKER)
  )
  const originTurn =
    id !== null && !isWakeNote && invocations.parentOf(id, toolUseId) === undefined
      ? input.resolveOrigin?.(id, toolUseId)
      : undefined
  if ((toolUseId !== undefined && input.isForwardedParentTool(toolUseId)) || originTurn) {
    if (frameId) {
      wakeFrames.set(frameId, true)
    }
    input.open(id, originTurn)
  }
}
