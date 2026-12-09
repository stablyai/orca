import { CLAUDE_BACKGROUND_TASK_SILENT_REFRESH_SUBTYPES } from './claude-background-task-frames'
import type { ClaudeTaskInvocations } from './claude-task-invocations'
import {
  canonicalClaudeBackgroundTaskId,
  claudeBackgroundTaskToolUseId
} from './claude-background-task-row-lifecycle'
import { isSettledBackgroundTaskState } from '../../../shared/native-chat/input/task-lists/native-chat-background-task-row'
import { orcaCliDisplayToolInput } from '../../../shared/cli/orca-cli-display-command'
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

function resolveClaudeTaskOrigin(
  id: string | null,
  frame: Record<string, unknown>,
  invocations: ClaudeTaskInvocations,
  resolveOrigin?: (taskId: string, toolUseId?: string) => string | undefined,
  row?: ClaudeBackgroundTaskRow
): { toolUseId?: string; origin?: string } {
  const toolUseId =
    claudeBackgroundTaskToolUseId(frame) ??
    row?.toolUseId ??
    row?.invocation?.toolUseId ??
    (id !== null ? (invocations.get(id)?.toolUseId ?? invocations.savedLaunch(id)) : undefined)
  const origin =
    id !== null &&
    row?.invocation?.parentTaskId === undefined &&
    invocations.parentOf(id, toolUseId) === undefined
      ? resolveOrigin?.(id, toolUseId)
      : undefined
  return { toolUseId, origin }
}

export function createClaudeBackgroundTaskTurnOpener(
  openOutputTurn:
    | ((frame: Record<string, unknown>, observedAt: number, origin?: string) => void)
    | undefined,
  invocations: ClaudeTaskInvocations,
  resolveOrigin?: (taskId: string, toolUseId?: string) => string | undefined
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
    const resolvedOrigin =
      origin ??
      (frame &&
      row &&
      isSettledBackgroundTaskState(row.block.state) &&
      (frame.subtype === 'task_updated' || frame.subtype === 'task_notification')
        ? resolveClaudeTaskOrigin(id, frame, invocations, resolveOrigin, row).origin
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
        openOutputTurn?.(journaling.frame, journaling.observedAt, resolvedOrigin)
      }
    }
  }
}

const SHELL_SEP = /^(?:&&|\|\||[;\n|])$/
const WRAPPER_ARG_FLAGS = new Map<string, RegExp>([
  ['timeout', /^(?:-[sk]|--(?:signal|kill-after))$/],
  ['gtimeout', /^(?:-[sk]|--(?:signal|kill-after))$/],
  ['env', /^-[uC]$/],
  ['exec', /^-a$/],
  ['nice', /^-n$/]
])

const commandBase = (token: string | undefined) =>
  (token ?? '')
    .replace(/^['"]|['"]$/g, '')
    .split(/[\\/]/)
    .pop() ?? ''

function skipShellPrefixes(parts: readonly string[], start: number): number {
  let i = start
  while (i < parts.length && !SHELL_SEP.test(parts[i]!)) {
    if (/^[A-Za-z_]\w*=/.test(parts[i]!)) {
      i += 1
      continue
    }
    const wrapper = commandBase(parts[i])
    if (!/^(?:g?timeout|env|nohup|exec|command|nice)$/.test(wrapper)) {
      break
    }
    const argFlag = WRAPPER_ARG_FLAGS.get(wrapper)
    i += 1
    while (i < parts.length && !SHELL_SEP.test(parts[i]!) && parts[i]!.startsWith('-')) {
      const flag = parts[i]!
      if (wrapper === 'command' && /^-[vV]$/.test(flag)) {
        return i
      }
      i += 1
      if (flag === '--') {
        break
      }
      if (argFlag?.test(flag) && i < parts.length && !SHELL_SEP.test(parts[i]!)) {
        i += 1
      }
    }
    if (/^g?timeout$/.test(wrapper) && i < parts.length && !SHELL_SEP.test(parts[i]!)) {
      i += 1
    }
  }
  return i
}

/** True when a Bash command invokes `orca orchestration worker-start` (ignoring quoted args). */
export function isOrcaWorkerStartTool(name: unknown, input: unknown): boolean {
  if (typeof name !== 'string' || name.toLowerCase() !== 'bash') {
    return false
  }
  const cmd =
    input !== null && typeof input === 'object' && 'command' in input ? input.command : undefined
  if (typeof cmd !== 'string') {
    return false
  }
  const parts =
    orcaCliDisplayToolInput(name, cmd).match(
      /&&|\|\||[;\n|]|(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s"'&|;\n])+/g
    ) ?? []
  for (let i = 0; i < parts.length;) {
    while (i < parts.length && SHELL_SEP.test(parts[i]!)) {
      i += 1
    }
    i = skipShellPrefixes(parts, i)
    if (
      /^(?:orca(?:-[a-z0-9-]+)?(?:\.exe)?|\$\{?ORCA_CLI_COMMAND(?::-orca)?\}?)$/i.test(
        commandBase(parts[i])
      ) &&
      parts[i + 1] === 'orchestration' &&
      parts[i + 2] === 'worker-start'
    ) {
      return true
    }
    while (i < parts.length && !SHELL_SEP.test(parts[i]!)) {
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
  const { toolUseId, origin } = resolveClaudeTaskOrigin(
    id,
    message,
    invocations,
    input.resolveOrigin
  )
  if ((toolUseId !== undefined && input.isForwardedParentTool(toolUseId)) || origin) {
    if (frameId) {
      wakeFrames.set(frameId, true)
    }
    input.open(id, origin)
  }
}
