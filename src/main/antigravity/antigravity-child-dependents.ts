// Track open nested subagents and non-daemon background tasks inside a child transcript so a
// subagent is not marked completed right after a progress reply while its own dependents still run.

import { unquoteTranscriptArg, type TranscriptLine } from './antigravity-child-transcript-codec'

const MAX_KNOWN_NESTED_SUBAGENTS = 128
const MAX_PENDING_TOOL_STEPS = 64
const MESSAGE_HEADER_LINE = /^\[Message\](?=\s|$)/m
const SYSTEM_MESSAGE_CLOSE = '</system_message>'
const SPAWN_RESULT_LINE = /^Created the following subagent:/m
const BACKGROUND_TASK_LINE = /^Tool is running as a background task with task id:\s*([^\s\r\n]+)/m
const SUBAGENT_IDLE_NOTICE = /Subagent\s+([A-Za-z0-9-]+)\s+has gone idle\./i
const SUBAGENT_ERROR_NOTICE =
  /^The subagent\b[^\n]{0,512}?\bwith id\s+"?([A-Za-z0-9-]{1,128})"?\s+encountered an error and has either stopped or failed to start execution/i

type PendingBackgroundTool = {
  isDaemon: boolean
  oneShot: boolean
}

export type AntigravityChildDependents = {
  nestedSubagents: Set<string>
  knownNestedSubagents: Set<string>
  backgroundTasks: Map<string, { oneShot: boolean }>
  pendingToolSteps: Map<number, PendingBackgroundTool>
}

export function createAntigravityChildDependents(): AntigravityChildDependents {
  return {
    nestedSubagents: new Set(),
    knownNestedSubagents: new Set(),
    backgroundTasks: new Map(),
    pendingToolSteps: new Map()
  }
}

export function clearAntigravityChildDependents(dependents: AntigravityChildDependents): void {
  dependents.nestedSubagents.clear()
  dependents.knownNestedSubagents.clear()
  dependents.backgroundTasks.clear()
  dependents.pendingToolSteps.clear()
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
  pending: Map<number, PendingBackgroundTool>,
  stepIndex: number,
  meta: PendingBackgroundTool
): void {
  if (pending.size >= MAX_PENDING_TOOL_STEPS) {
    const oldest = pending.keys().next().value
    if (oldest !== undefined) {
      pending.delete(oldest)
    }
  }
  pending.set(stepIndex, meta)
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
  if (
    body.includes(`Task id "${taskId}" finished with result:`) ||
    body.includes(`Task id "${taskId}" was canceled with result:`)
  ) {
    return true
  }
  return oneShot
}

export function observeAntigravityChildDependentEntry(
  dependents: AntigravityChildDependents,
  entry: TranscriptLine
): void {
  const content = entry.content ?? ''
  if (entry.type === 'PLANNER_RESPONSE') {
    dependents.pendingToolSteps.clear()
    if (!entry.tool_calls) {
      return
    }
    for (let idx = 0; idx < entry.tool_calls.length; idx += 1) {
      const call = entry.tool_calls[idx]
      const args = call.args
      const expectedStepIndex =
        entry.step_index !== undefined ? entry.step_index + 1 + idx : undefined
      if (call.name === 'run_command' && expectedStepIndex !== undefined) {
        recordPendingToolStep(dependents.pendingToolSteps, expectedStepIndex, {
          isDaemon: isTruthyArg(args?.IsDaemon),
          oneShot: false
        })
      } else if (call.name === 'schedule' && expectedStepIndex !== undefined) {
        recordPendingToolStep(dependents.pendingToolSteps, expectedStepIndex, {
          isDaemon: isTruthyArg(args?.IsDaemon),
          oneShot: hasDefinedArg(args?.DurationSeconds) && !hasDefinedArg(args?.CronExpression)
        })
      } else if (call.name === 'manage_subagents' && args) {
        const action = unquoteTranscriptArg(args.Action)
        if (action === 'kill_all') {
          dependents.nestedSubagents.clear()
        } else if (action === 'kill') {
          for (const match of unquoteTranscriptArg(args.ConversationIds).matchAll(
            /[0-9a-f-]{36}/gi
          )) {
            dependents.nestedSubagents.delete(match[0])
          }
        }
      } else if (call.name === 'manage_task' && args) {
        if (unquoteTranscriptArg(args.Action) === 'kill') {
          const taskId = unquoteTranscriptArg(args.TaskId).trim()
          if (taskId) {
            dependents.backgroundTasks.delete(taskId)
          }
        }
      } else if (call.name === 'send_message' && args) {
        const recipient = unquoteTranscriptArg(args.Recipient).trim()
        if (recipient && dependents.knownNestedSubagents.has(recipient)) {
          dependents.nestedSubagents.add(recipient)
        }
      }
    }
    return
  }

  if (entry.type === 'GENERIC') {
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
      const meta =
        entry.step_index !== undefined
          ? dependents.pendingToolSteps.get(entry.step_index)
          : undefined
      if (entry.step_index !== undefined) {
        dependents.pendingToolSteps.delete(entry.step_index)
      }
      if (!meta?.isDaemon) {
        dependents.backgroundTasks.set(taskId, { oneShot: meta?.oneShot === true })
      }
    } else if (entry.step_index !== undefined) {
      dependents.pendingToolSteps.delete(entry.step_index)
    }
    return
  }

  if (entry.type === 'SYSTEM_MESSAGE' && content) {
    const { sender, body } = parseSystemMessageEnvelope(content)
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
      dependents.nestedSubagents.clear()
      dependents.backgroundTasks.clear()
      return
    }
    if (sender?.toLowerCase() === 'system') {
      const failedId = SUBAGENT_ERROR_NOTICE.exec(body)?.[1]
      if (failedId) {
        dependents.nestedSubagents.delete(failedId)
      }
      return
    }
    if (sender) {
      const trackedTask = dependents.backgroundTasks.get(sender)
      if (trackedTask && isTerminalBackgroundTaskMessage(sender, body, trackedTask.oneShot)) {
        dependents.backgroundTasks.delete(sender)
      }
    }
  }
}
