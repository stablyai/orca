// Track open nested subagents and non-daemon background tasks inside a child transcript so a
// subagent is not marked completed right after a progress reply while its own dependents still run.

import { unquoteTranscriptArg, type TranscriptLine } from './antigravity-child-transcript-codec'

const MAX_KNOWN_NESTED_SUBAGENTS = 128
const MAX_PENDING_TOOL_STEPS = 64
const MESSAGE_HEADER_LINE = /^\[Message\](?=\s|$)/m
const SYSTEM_MESSAGE_CLOSE = '</system_message>'
const SPAWN_RESULT_LINE = /^Created the following subagent:/m
const BACKGROUND_TASK_LINE = /^Tool is running as a background task with task id:\s*([^\s\r\n]+)/m
const SUBAGENT_KILL_CONFIRMED = /^(?:Successfully killed \d+ subagent|No active subagents)/m
const TASK_KILL_CONFIRMED = /^Task "([^"\r\n]+)" (?:cancell?ed|is not running)\b/m
const SEND_MESSAGE_CONFIRMED = /^Message sent to "([^"\r\n]+)"\./m
const TASK_TERMINAL_NOTICE =
  /^Task id "([^"\r\n]+)" (?:finished|was canceled|was cancelled|failed|timed out)(?: with (?:result|error):|\.)?/
const STILL_RUNNING_NOTICE = /^Background command is still running after \d+[a-z]*:(?:\s|$)/
const SUBAGENT_IDLE_NOTICE = /Subagent\s+([A-Za-z0-9-]+)\s+has gone idle\./i
const SUBAGENT_ERROR_NOTICE =
  /^The subagent\b[^\n]{0,512}?\bwith id\s+"?([A-Za-z0-9-]{1,128})"?\s+encountered an error and has either stopped or failed to start execution/i

type PendingToolAction =
  | { kind: 'background-task'; isDaemon: boolean; oneShot: boolean }
  | { kind: 'kill-subagents'; ids?: readonly string[] }
  | { kind: 'kill-task'; taskId: string }
  | { kind: 'send-message'; recipient: string }

export type AntigravityChildDependents = {
  nestedSubagents: Set<string>
  knownNestedSubagents: Set<string>
  backgroundTasks: Map<string, { oneShot: boolean }>
  pendingToolSteps: Map<number, PendingToolAction>
}

export function createAntigravityChildDependents(): AntigravityChildDependents {
  return {
    nestedSubagents: new Set(),
    knownNestedSubagents: new Set(),
    backgroundTasks: new Map(),
    pendingToolSteps: new Map()
  }
}

export function clearOpenAntigravityChildDependents(dependents: AntigravityChildDependents): void {
  dependents.nestedSubagents.clear()
  dependents.backgroundTasks.clear()
  dependents.pendingToolSteps.clear()
}

export function clearAntigravityChildDependents(dependents: AntigravityChildDependents): void {
  clearOpenAntigravityChildDependents(dependents)
  dependents.knownNestedSubagents.clear()
}

export function hasOpenAntigravityChildDependents(dependents: AntigravityChildDependents): boolean {
  return dependents.nestedSubagents.size > 0 || dependents.backgroundTasks.size > 0
}

function isTruthyArg(value: unknown): boolean {
  if (value === true) {
    return true
  }
  return typeof value === 'string' && unquoteTranscriptArg(value).toLowerCase() === 'true'
}

function hasDefinedArg(value: unknown): boolean {
  if (value === undefined || value === null) {
    return false
  }
  return typeof value !== 'string' || unquoteTranscriptArg(value).trim().length > 0
}

function stripSystemMessageClose(body: string): string {
  const trimmed = body.trim()
  return trimmed.slice(-SYSTEM_MESSAGE_CLOSE.length).toLowerCase() === SYSTEM_MESSAGE_CLOSE
    ? trimmed.slice(0, -SYSTEM_MESSAGE_CLOSE.length).trimEnd()
    : trimmed
}

function parseSystemMessageEnvelope(content: string): { sender?: string; body: string } {
  const headerStart = MESSAGE_HEADER_LINE.exec(content)?.index
  if (headerStart === undefined) {
    return { body: content }
  }
  const lineEnd = content.indexOf('\n', headerStart)
  const headerLine = content.slice(headerStart, lineEnd === -1 ? undefined : lineEnd)
  const contentIndex = headerLine.indexOf(' content=')
  const header = contentIndex === -1 ? headerLine : headerLine.slice(0, contentIndex)
  const sender = /\bsender=([^\s]+)(?=\s|$)/.exec(header)?.[1]
  const body =
    contentIndex === -1
      ? ''
      : stripSystemMessageClose(content.slice(headerStart + contentIndex + ' content='.length))
  return { sender, body }
}

function recordPendingToolStep(
  pending: Map<number, PendingToolAction>,
  stepIndex: number,
  action: PendingToolAction
): void {
  if (pending.size >= MAX_PENDING_TOOL_STEPS) {
    const oldest = pending.keys().next().value
    if (oldest !== undefined) {
      pending.delete(oldest)
    }
  }
  pending.set(stepIndex, action)
}

function rememberNestedSubagent(dependents: AntigravityChildDependents, id: string): void {
  dependents.nestedSubagents.add(id)
  if (
    !dependents.knownNestedSubagents.has(id) &&
    dependents.knownNestedSubagents.size >= MAX_KNOWN_NESTED_SUBAGENTS
  ) {
    const oldest = dependents.knownNestedSubagents.values().next().value
    if (oldest !== undefined) {
      dependents.knownNestedSubagents.delete(oldest)
    }
  }
  dependents.knownNestedSubagents.add(id)
}

function isTerminalBackgroundTaskMessage(taskId: string, body: string, oneShot: boolean): boolean {
  const trimmed = body.trimStart()
  const terminal = TASK_TERMINAL_NOTICE.exec(trimmed)
  if (terminal && terminal[1] === taskId) {
    return true
  }
  if (STILL_RUNNING_NOTICE.test(trimmed)) {
    return false
  }
  return oneShot
}

function recordPlannerToolRequests(
  dependents: AntigravityChildDependents,
  entry: TranscriptLine
): void {
  dependents.pendingToolSteps.clear()
  if (!entry.tool_calls || entry.step_index === undefined) {
    return
  }
  for (let idx = 0; idx < entry.tool_calls.length; idx += 1) {
    const call = entry.tool_calls[idx]
    const args = call.args
    const expectedStepIndex = entry.step_index + 1 + idx
    if (call.name === 'run_command') {
      recordPendingToolStep(dependents.pendingToolSteps, expectedStepIndex, {
        kind: 'background-task',
        isDaemon: isTruthyArg(args?.IsDaemon),
        oneShot: false
      })
    } else if (call.name === 'schedule') {
      recordPendingToolStep(dependents.pendingToolSteps, expectedStepIndex, {
        kind: 'background-task',
        isDaemon: isTruthyArg(args?.IsDaemon),
        oneShot: hasDefinedArg(args?.DurationSeconds) && !hasDefinedArg(args?.CronExpression)
      })
    } else if (call.name === 'manage_subagents' && args) {
      const action = unquoteTranscriptArg(args.Action)
      if (action === 'kill_all') {
        recordPendingToolStep(dependents.pendingToolSteps, expectedStepIndex, {
          kind: 'kill-subagents'
        })
      } else if (action === 'kill') {
        const ids = [...unquoteTranscriptArg(args.ConversationIds).matchAll(/[0-9a-f-]{36}/gi)].map(
          (match) => match[0]
        )
        if (ids.length > 0) {
          recordPendingToolStep(dependents.pendingToolSteps, expectedStepIndex, {
            kind: 'kill-subagents',
            ids
          })
        }
      }
    } else if (call.name === 'manage_task' && args) {
      if (unquoteTranscriptArg(args.Action) === 'kill') {
        const taskId = unquoteTranscriptArg(args.TaskId).trim()
        if (taskId) {
          recordPendingToolStep(dependents.pendingToolSteps, expectedStepIndex, {
            kind: 'kill-task',
            taskId
          })
        }
      }
    } else if (call.name === 'send_message' && args) {
      const recipient = unquoteTranscriptArg(args.Recipient).trim()
      if (recipient) {
        recordPendingToolStep(dependents.pendingToolSteps, expectedStepIndex, {
          kind: 'send-message',
          recipient
        })
      }
    }
  }
}

export function observeAntigravityChildDependentEntry(
  dependents: AntigravityChildDependents,
  entry: TranscriptLine
): void {
  const content = entry.content ?? ''
  if (entry.type === 'PLANNER_RESPONSE') {
    recordPlannerToolRequests(dependents, entry)
    return
  }

  if (entry.type === 'GENERIC') {
    const pending =
      entry.step_index !== undefined ? dependents.pendingToolSteps.get(entry.step_index) : undefined
    const spawnMarker = SPAWN_RESULT_LINE.exec(content)
    if (spawnMarker) {
      const id = /"conversationId"\s*:\s*"([^"]+)"/.exec(
        content.slice(spawnMarker.index + spawnMarker[0].length)
      )?.[1]
      if (id) {
        rememberNestedSubagent(dependents, id)
      }
    }
    const taskMatch = BACKGROUND_TASK_LINE.exec(content)
    if (taskMatch) {
      const taskId = taskMatch[1]
      const meta = pending?.kind === 'background-task' ? pending : undefined
      if (entry.step_index !== undefined && entry.status !== 'RUNNING') {
        dependents.pendingToolSteps.delete(entry.step_index)
      }
      if (!meta?.isDaemon) {
        dependents.backgroundTasks.set(taskId, { oneShot: meta?.oneShot === true })
      }
      return
    }
    if (entry.status === 'DONE') {
      if (pending?.kind === 'kill-task') {
        const killedTask = TASK_KILL_CONFIRMED.exec(content)?.[1]
        if (killedTask === pending.taskId) {
          dependents.backgroundTasks.delete(killedTask)
        }
      } else if (pending?.kind === 'send-message') {
        const sentRecipient = SEND_MESSAGE_CONFIRMED.exec(content)?.[1]
        if (
          sentRecipient === pending.recipient &&
          dependents.knownNestedSubagents.has(sentRecipient)
        ) {
          dependents.nestedSubagents.add(sentRecipient)
        }
      } else if (pending?.kind === 'kill-subagents' && SUBAGENT_KILL_CONFIRMED.test(content)) {
        if (pending.ids) {
          for (const id of pending.ids) {
            dependents.nestedSubagents.delete(id)
          }
        } else {
          dependents.nestedSubagents.clear()
        }
      }
    }
    if (entry.step_index !== undefined && entry.status !== 'RUNNING') {
      dependents.pendingToolSteps.delete(entry.step_index)
    }
    return
  }

  if (entry.type === 'SYSTEM_MESSAGE' && content) {
    const { sender, body } = parseSystemMessageEnvelope(content)
    const isAuthoritative = !sender || sender.toLowerCase() === 'system'
    if (isAuthoritative) {
      const idleId = SUBAGENT_IDLE_NOTICE.exec(body)?.[1]
      if (idleId) {
        dependents.nestedSubagents.delete(idleId)
        return
      }
      if (
        body.includes('All your subagents and background tasks have been stopped') ||
        body.includes('stopped due to user force cancellation') ||
        body.includes('stopped due to server restart')
      ) {
        clearOpenAntigravityChildDependents(dependents)
        return
      }
      if (/^\[Notice\] All your background tasks have been stopped\b/.test(body.trimStart())) {
        dependents.backgroundTasks.clear()
        return
      }
      if (sender?.toLowerCase() === 'system') {
        const failedId = SUBAGENT_ERROR_NOTICE.exec(body)?.[1]
        if (failedId) {
          dependents.nestedSubagents.delete(failedId)
        }
      }
      return
    }
    const trackedTask = dependents.backgroundTasks.get(sender)
    if (trackedTask && isTerminalBackgroundTaskMessage(sender, body, trackedTask.oneShot)) {
      dependents.backgroundTasks.delete(sender)
    }
  }
}
