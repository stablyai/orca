import { STORED_OUTPUT_MAX_CHARS } from './stored-rest-words'
import { formatDeadlineDuration } from './worker-command-deadline-policy'
import { redactFailure } from './worker-turn-stop-wording'

export const WORKER_COMMAND_SECOND_DEADLINE_SUBJECT =
  'Worker command wait reached its deadline a second time'

const COMMAND_LABEL_MAX_CHARS = 300

function isoTime(at: number | undefined): string | null {
  const date = typeof at === 'number' ? new Date(at) : null
  return date && Number.isFinite(date.getTime()) ? date.toISOString() : null
}

function sanitizeCommand(command: string): string {
  const line = redactFailure(command).replace(/\s+/g, ' ').trim()
  return line.length > COMMAND_LABEL_MAX_CHARS
    ? `${line.slice(0, COMMAND_LABEL_MAX_CHARS - 1)}\u2026`
    : line
}

function formatCommandList(commands: readonly string[]): string {
  const sanitized = commands.map(sanitizeCommand).filter((c) => c.length > 0)
  const named = sanitized[0] ? `\`${sanitized[0]}\`` : 'your running command'
  const more = sanitized.length > 1 ? ` (and ${sanitized.length - 1} more)` : ''
  return `${named}${more}`
}

function formatLastOutput(lastOutput: string | undefined): string | undefined {
  if (!lastOutput) {
    return undefined
  }
  const redacted = redactFailure(lastOutput).trim()
  if (!redacted) {
    return undefined
  }
  return redacted.length > STORED_OUTPUT_MAX_CHARS
    ? `\u2026${redacted.slice(-STORED_OUTPUT_MAX_CHARS)}`
    : redacted
}

/** Plain worker wake message sent at the 1st or 2nd command deadline. */
export function describeCommandDeadlineWorkerWake(
  commands: readonly string[],
  deadlineMs: number,
  occurrence: 1 | 2
): { subject: string; body: string } {
  const label = formatDeadlineDuration(deadlineMs)
  const target = formatCommandList(commands)
  if (occurrence === 1) {
    return {
      subject: `Command wait reached ${label}`,
      body: `Orca: your wait on ${target} reached ${label}. Nothing was stopped. Check whether it is still making progress; stop it if it is hung. This is not coordinator mail; don't reply to it.`
    }
  }
  return {
    subject: `Command wait reached ${label} a second time`,
    body: `Orca: your wait on ${target} reached ${label} a second time. Nothing was stopped, and Orca notified your coordinator. Check whether it is still making progress; stop it if it is hung. This is not coordinator mail; don't reply to it.`
  }
}

export type CommandSecondDeadlineLeadInput = {
  from: string
  task: string
  dispatchId: string
  turn: 'open' | 'ended'
  commands: readonly string[]
  deadlineMs: number
  waitStartedAt?: number
  waitedMs: number
  /** Epoch ms of last coordinator report, `undefined` when none was sent, or `'unknown'` on read failure. */
  lastReportAt: number | undefined | 'unknown'
  /** Turn's last assistant words (redacted and clipped here); absent for terminal open turns. */
  lastOutput?: string
  /** True when the surface observes assistant messages (shows "It left no final message." if empty). */
  reportMissingOutput?: boolean
}

/** Second-deadline lead notice wording (adapted from #58380): names the command, the last report
 *  time (or that none was sent), and the turn's redacted, clipped last words. */
export function describeCommandSecondDeadlineLeadNote(
  input: CommandSecondDeadlineLeadInput
): string {
  const sanitized = input.commands.map(sanitizeCommand).filter((c) => c.length > 0)
  const named = sanitized[0] ? `\`${sanitized[0]}\`` : 'a command'
  const more = sanitized.length > 1 ? ` (and ${sanitized.length - 1} more)` : ''
  const deadlineLabel = formatDeadlineDuration(input.deadlineMs)
  const elapsedLabel = formatDeadlineDuration(input.waitedMs)
  const sinceIso = isoTime(input.waitStartedAt)
  const reported = typeof input.lastReportAt === 'number' ? isoTime(input.lastReportAt) : null
  const output = formatLastOutput(input.lastOutput)
  const opening =
    input.turn === 'ended'
      ? `Worker ${input.from} ended its turn on task ${input.task}${sinceIso ? ` at ${sinceIso}` : ''} and its wait on ${named}${more} reached its ${deadlineLabel} deadline a second time (${elapsedLabel} total).`
      : `Worker ${input.from}'s wait on ${named}${more} on task ${input.task}${sinceIso ? ` since ${sinceIso}` : ''} reached its ${deadlineLabel} deadline a second time (${elapsedLabel} total).`
  const reportLine = reported
    ? `Its last report to you before that was at ${reported}.`
    : input.lastReportAt === undefined
      ? 'It sent you no report on this task before that.'
      : 'Orca could not read when it last reported to you.'
  return [
    opening,
    reportLine,
    'Orca woke the worker at the first deadline and again now; nothing was stopped. Orca sends no further reminder for this wait.',
    `Check it with your Orca CLI's \`orchestration worker-read --dispatch ${input.dispatchId}\`, or stop it with \`orchestration worker-stop --dispatch ${input.dispatchId}\`.`,
    ...(output
      ? ['Last output:', output]
      : input.reportMissingOutput
        ? ['It left no final message.']
        : [])
  ].join('\n')
}
