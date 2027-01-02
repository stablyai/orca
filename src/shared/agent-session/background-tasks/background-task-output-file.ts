// A background command's log, as Claude writes it: `<…>/tasks/<taskId>.output`.

const TASK_ID = /^[A-Za-z0-9_-]{1,128}$/
// Not `//host/share` or `/\host/share`: opening one makes Windows contact that host.
const ABSOLUTE = /^(?:\/(?![\\/])|[A-Za-z]:[\\/])/
const LAUNCH_MARKER = 'Output is being written to: '

/** Most of a log a reader gets; a longer one gives its end. */
export const BACKGROUND_TASK_OUTPUT_TAIL_BYTES = 64 * 1024

export const AGENT_SESSION_BACKGROUND_TASK_OUTPUT_METHOD =
  'agentSession.backgroundTaskOutput' as const

export type BackgroundTaskOutputText = {
  text: string
  /** The log is longer than the text, which is its end. */
  truncated: boolean
}

/** One read of a log. `revision` lets a poll skip a log that has not grown. */
export type AgentSessionBackgroundTaskOutput =
  | ({ status: 'read'; revision: string } & BackgroundTaskOutputText)
  | { status: 'unchanged' }
  /** Not known, gone or unreadable. */
  | { status: 'missing' }

/** Whether a task id can name a log file at all; Codex's cannot. */
export function isBackgroundTaskOutputId(taskId: string): boolean {
  return TASK_ID.test(taskId)
}

/** Whether `path` names this task's own log, so the reader never serves any other file.
 *  Splits on both separators: the CLI may run on another OS than the one checking. */
export function isBackgroundTaskOutputPath(path: string, taskId: string): boolean {
  if (!TASK_ID.test(taskId) || !ABSOLUTE.test(path)) {
    return false
  }
  const parts = path.split(/[\\/]/)
  return !parts.includes('..') && parts.at(-1) === `${taskId}.output` && parts.at(-2) === 'tasks'
}

/** The log path in Claude's reply to a backgrounded command, the only place the CLI names it while
 *  the command runs. The wording is no contract: a miss waits for the finish notification. The last
 *  mention counts, since a command that timed out has its own output before the sentence. */
export function claudeBackgroundLaunchOutputPath(text: string, taskId: string): string | null {
  const start = text.lastIndexOf(LAUNCH_MARKER)
  if (start === -1) {
    return null
  }
  const rest = text.slice(start + LAUNCH_MARKER.length)
  const name = `${taskId}.output`
  const end = rest.indexOf(name)
  if (end === -1) {
    return null
  }
  const path = rest.slice(0, end + name.length)
  return !/[\r\n]/.test(path) && isBackgroundTaskOutputPath(path, taskId) ? path : null
}
