import { redactString } from '../../../../../shared/observability/redactor'
import { replaceWrappedDispatchCapabilities } from '../../terminal-authority/views/worker-terminal-redaction'
import type { WorkerTurnStop } from './worker-turn-stop-report'

/** A relayed copy may carry a time no date can hold. */
function isoTime(at: number | undefined): string | null {
  const date = typeof at === 'number' ? new Date(at) : null
  return date && Number.isFinite(date.getTime()) ? date.toISOString() : null
}

const RESTARTED = {
  live: 'Orca has seen no new turn from it since. It may be waiting on purpose; nothing was stopped.',
  idle: 'Orca restarted since. Its chat is idle on that turn and shows no running background task, so nothing may wake it.',
  unseen:
    'Orca restarted since and has not seen its chat again, so whether its background task survived is unknown.'
} as const

/** The quiet-wait notice: what the worker waited on, when it last reported, and what its turn last said
 *  (already redacted and clipped). The agent chose the command and the words, so they are data, not
 *  instructions. Says only what Orca saw: never that the task is still running. */
export function describeBackgroundWait(
  stop: Pick<WorkerTurnStop, 'from' | 'backgroundWait' | 'restartedWait' | 'lastReportAt'>,
  { task, dispatchId }: { task: string; dispatchId: string },
  lastOutput: string | undefined
): string {
  const commands = stop.backgroundWait?.commands ?? []
  const named = commands[0]
    ? ` \`${redactString(replaceWrappedDispatchCapabilities(commands[0]).value)}\``
    : ''
  const more = commands.length > 1 ? ` (and ${commands.length - 1} more)` : ''
  const ended = isoTime(stop.backgroundWait?.since)
  const reported = typeof stop.lastReportAt === 'number' ? isoTime(stop.lastReportAt) : null
  return [
    `Worker ${stop.from} ended its turn on task ${task}${ended ? ` at ${ended}` : ''} while its background task${named}${more} ran.`,
    reported
      ? `Its last report to you before that was at ${reported}.`
      : stop.lastReportAt === undefined
        ? 'It sent you no report on this task before that.'
        : 'Orca could not read when it last reported to you.',
    RESTARTED[stop.restartedWait ?? 'live'],
    `Check it with your Orca CLI's \`orchestration worker-read --dispatch ${dispatchId}\`, or stop it with \`orchestration worker-stop --dispatch ${dispatchId}\`.`,
    ...(lastOutput ? ['Last output:', lastOutput] : ['It left no final message.'])
  ].join('\n')
}
