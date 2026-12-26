// Track open nested subagents and non-daemon, non-repeating background tasks from new child
// transcript entries so a replied subagent is not marked completed before its own work settles.

import { unquoteTranscriptArg, type TranscriptLine } from './antigravity-child-transcript-codec'

const MAX_PENDING_STEPS = 64
const MESSAGE_HEADER_LINE = /^\[Message\](?=\s|$)/m
const SYSTEM_MESSAGE_CLOSE = '</system_message>'
const SPAWN_RESULT_LINE = /^Created the following subagent:/m
const BACKGROUND_TASK_LINE = /^Tool is running as a background task with task id:\s*([^\s\r\n]+)/m
const TASK_ID_PATTERN = /(?:^|\/)task-\d+$/
const SUBAGENT_KILL_CONFIRMED = /^(?:Successfully killed \d+ subagent|No active subagents)/m
const TASK_KILL_CONFIRMED = /^Task "([^"\r\n]+)" (?:cancell?ed|is not running)\b/m
const STILL_RUNNING_NOTICE = /^Background command is still running after \d+[a-z]*:(?:\s|$)/
const TASK_ONLY_STOP_NOTICE = /^\[Notice\] All your background tasks have been stopped\b/
const SUBAGENT_IDLE_NOTICE = /Subagent\s+([A-Za-z0-9-]+)\s+has gone idle\./i
const SUBAGENT_ERROR_NOTICE =
  /^The subagent\b[^\n]{0,512}?\bwith id\s+"?([A-Za-z0-9-]{1,128})"?\s+encountered an error and has either stopped or failed to start execution/i

type PendingStepAction = 'skip' | 'kill-all' | readonly string[]

export type AntigravityChildDependents = {
  openIds: Set<string>
  pendingSteps: Map<number, PendingStepAction>
}

export function createAntigravityChildDependents(): AntigravityChildDependents {
  return {
    openIds: new Set(),
    pendingSteps: new Map()
  }
}

export function clearAntigravityChildDependents(dependents: AntigravityChildDependents): void {
  dependents.openIds.clear()
  dependents.pendingSteps.clear()
}

export function hasOpenAntigravityChildDependents(dependents: AntigravityChildDependents): boolean {
  return dependents.openIds.size > 0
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

function recordPendingStep(
  pending: Map<number, PendingStepAction>,
  stepIndex: number,
  action: PendingStepAction
): void {
  if (pending.size >= MAX_PENDING_STEPS) {
    const oldest = pending.keys().next().value
    if (oldest !== undefined) {
      pending.delete(oldest)
    }
  }
  pending.set(stepIndex, action)
}

function deleteMatchingIds(openIds: Set<string>, predicate: (id: string) => boolean): void {
  for (const id of openIds) {
    if (predicate(id)) {
      openIds.delete(id)
    }
  }
}

function recordPlannerStepActions(
  dependents: AntigravityChildDependents,
  entry: TranscriptLine
): void {
  dependents.pendingSteps.clear()
  if (!entry.tool_calls || entry.step_index === undefined) {
    return
  }
  for (let idx = 0; idx < entry.tool_calls.length; idx += 1) {
    const call = entry.tool_calls[idx]
    const args = call.args
    const expectedStepIndex = entry.step_index + 1 + idx
    if (call.name === 'run_command' && isTruthyArg(args?.IsDaemon)) {
      recordPendingStep(dependents.pendingSteps, expectedStepIndex, 'skip')
    } else if (
      call.name === 'schedule' &&
      (isTruthyArg(args?.IsDaemon) || hasDefinedArg(args?.CronExpression))
    ) {
      recordPendingStep(dependents.pendingSteps, expectedStepIndex, 'skip')
    } else if (call.name === 'manage_subagents' && args) {
      const action = unquoteTranscriptArg(args.Action)
      if (action === 'kill_all') {
        recordPendingStep(dependents.pendingSteps, expectedStepIndex, 'kill-all')
      } else if (action === 'kill') {
        const ids = [...unquoteTranscriptArg(args.ConversationIds).matchAll(/[0-9a-f-]{36}/gi)].map(
          (match) => match[0]
        )
        if (ids.length > 0) {
          recordPendingStep(dependents.pendingSteps, expectedStepIndex, ids)
        }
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
    recordPlannerStepActions(dependents, entry)
    return
  }

  if (entry.type === 'GENERIC') {
    const pending =
      entry.step_index !== undefined ? dependents.pendingSteps.get(entry.step_index) : undefined
    const spawnMarker = SPAWN_RESULT_LINE.exec(content)
    if (spawnMarker) {
      const id = /"conversationId"\s*:\s*"([^"]+)"/.exec(
        content.slice(spawnMarker.index + spawnMarker[0].length)
      )?.[1]
      if (id) {
        dependents.openIds.add(id)
      }
    }
    const taskMatch = BACKGROUND_TASK_LINE.exec(content)
    if (taskMatch) {
      if (pending !== 'skip') {
        dependents.openIds.add(taskMatch[1])
      }
      if (entry.step_index !== undefined && entry.status !== 'RUNNING') {
        dependents.pendingSteps.delete(entry.step_index)
      }
      return
    }
    if (entry.status === 'DONE') {
      const killedTask = TASK_KILL_CONFIRMED.exec(content)?.[1]
      if (killedTask) {
        dependents.openIds.delete(killedTask)
      }
      if (pending === 'kill-all' && SUBAGENT_KILL_CONFIRMED.test(content)) {
        deleteMatchingIds(dependents.openIds, (id) => !TASK_ID_PATTERN.test(id))
      } else if (Array.isArray(pending) && SUBAGENT_KILL_CONFIRMED.test(content)) {
        for (const id of pending) {
          dependents.openIds.delete(id)
        }
      }
    }
    if (entry.step_index !== undefined && entry.status !== 'RUNNING') {
      dependents.pendingSteps.delete(entry.step_index)
    }
    return
  }

  if (entry.type === 'SYSTEM_MESSAGE' && content) {
    const { sender, body } = parseSystemMessageEnvelope(content)
    const isAuthoritative = !sender || sender.toLowerCase() === 'system'
    if (isAuthoritative) {
      const idleId = SUBAGENT_IDLE_NOTICE.exec(body)?.[1]
      if (idleId) {
        dependents.openIds.delete(idleId)
        return
      }
      if (
        body.includes('All your subagents and background tasks have been stopped') ||
        body.includes('stopped due to user force cancellation') ||
        body.includes('stopped due to server restart')
      ) {
        dependents.openIds.clear()
        return
      }
      if (TASK_ONLY_STOP_NOTICE.test(body.trimStart())) {
        deleteMatchingIds(dependents.openIds, (id) => TASK_ID_PATTERN.test(id))
        return
      }
      if (sender?.toLowerCase() === 'system') {
        const failedId = SUBAGENT_ERROR_NOTICE.exec(body)?.[1]
        if (failedId) {
          dependents.openIds.delete(failedId)
        }
      }
      return
    }
    if (!dependents.openIds.has(sender)) {
      return
    }
    if (TASK_ID_PATTERN.test(sender) && STILL_RUNNING_NOTICE.test(body.trimStart())) {
      return
    }
    // Clear tracked tasks on any terminal/timer-fire notice and nested subagents on any reply.
    dependents.openIds.delete(sender)
  }
}
