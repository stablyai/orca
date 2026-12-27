// Track what an Antigravity subagent started and still waits on: nested subagents and background tasks.

import { parseParentTranscriptEntry } from './antigravity-child-parent-directives'
import { unquoteTranscriptArg, type TranscriptLine } from './antigravity-child-transcript-codec'

const TASK_STARTED = /^Tool is running as a background task with task id:\s*(\S+)/m
const TASK_KILLED = /^Task "([^"\r\n]+)" (?:cancelled|is not running)\b/m
const TASK_MESSAGE =
  /^\[Message\] (?:timestamp=\S+ )?sender=(\S+\/task-\d+) (?:priority=\S+ )?content=(Background command is still running after )?/m

export type AntigravityChildDependents = {
  openIds: Set<string>
  /** Result steps of the newest planner step's daemons and repeating schedules, which never end. */
  endlessSteps: Set<number>
}

export function observeAntigravityChildDependentEntry(
  { openIds, endlessSteps }: AntigravityChildDependents,
  entry: TranscriptLine
): void {
  const { type, status, step_index: step, content = '' } = entry
  if (type === 'PLANNER_RESPONSE') {
    endlessSteps.clear()
    for (const [index, { args }] of (entry.tool_calls ?? []).entries()) {
      const endless =
        unquoteTranscriptArg(args?.IsDaemon) === 'true' ||
        unquoteTranscriptArg(args?.CronExpression)
      if (endless && step !== undefined) {
        endlessSteps.add(step + 1 + index)
      }
    }
  } else if (type === 'GENERIC' && status === 'RUNNING') {
    const started = TASK_STARTED.exec(content)?.[1]
    if (started && (step === undefined || !endlessSteps.has(step))) {
      openIds.add(started)
    }
  } else if (type === 'GENERIC') {
    openIds.delete(TASK_KILLED.exec(content)?.[1] ?? '')
  } else if (type === 'SYSTEM_MESSAGE') {
    const message = TASK_MESSAGE.exec(content)
    if (message) {
      // Task output may quote any notice, so only its sender counts.
      if (!message[2]) {
        openIds.delete(message[1])
      }
      return
    }
  }
  // A subagent is the parent of its nested subagents, and its transcript reports them the same way.
  for (const directive of parseParentTranscriptEntry(entry)) {
    switch (directive.kind) {
      case 'spawned':
        openIds.add(directive.id)
        break
      case 'child-message':
      case 'idle':
      case 'failed':
        openIds.delete(directive.id)
        break
      case 'stop-ids':
        directive.ids.forEach((id) => openIds.delete(id))
        break
      case 'stop-all':
      case 'server-restart':
        openIds.clear()
        break
    }
  }
}
