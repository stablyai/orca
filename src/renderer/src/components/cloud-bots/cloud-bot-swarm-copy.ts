// Words for a swarm board's worker attempts and machines. Every state is the server's.
import type { Translate } from '@/i18n/use-translate'
import type { BoardTask } from './cloud-bot-swarm-layout'

export function cloudBotAttemptLabel(state: string, t: Translate): string | null {
  if (!state) {
    return null
  }
  switch (state) {
    case 'requested':
    case 'accepted':
      return t('cloudBots.board.attempt.waiting', 'waiting for a machine')
    case 'provisioning':
      return t('cloudBots.board.attempt.starting', 'starting its machine')
    case 'running':
      return t('cloudBots.board.attempt.running', 'working')
    case 'reporting':
      return t('cloudBots.board.attempt.reporting', 'reporting back')
    case 'succeeded':
      return t('cloudBots.board.attempt.succeeded', 'done')
    case 'failed':
      return t('cloudBots.board.attempt.failed', 'failed')
    case 'timed_out':
      return t('cloudBots.board.attempt.timedOut', 'ran out of time')
    case 'cancelled':
      return t('cloudBots.board.attempt.cancelled', 'cancelled')
    case 'lost':
      return t('cloudBots.board.attempt.lost', 'lost its machine')
    default:
      return null
  }
}

/** Only the machine states that say something the attempt doesn't. */
export function cloudBotSandboxLabel(
  state: string | null | undefined,
  t: Translate
): string | null {
  if (!state) {
    return null
  }
  switch (state) {
    case 'sleeping':
    case 'asleep':
    case 'stopped':
      return t('cloudBots.board.sandbox.asleep', 'machine asleep')
    case 'archived':
    case 'destroyed':
    case 'deleted':
      return t('cloudBots.board.sandbox.gone', 'machine removed')
    default:
      return null
  }
}

function durationBetween(from: number, to: number, t: Translate): string {
  const minutes = Math.floor(Math.max(0, to - from) / 60_000)
  if (minutes < 1) {
    return t('cloudBots.board.underMinute', 'under a minute')
  }
  if (minutes < 120) {
    return t('cloudBots.board.minutes', '{{count}} min', { count: minutes })
  }
  const hours = Math.floor(minutes / 60)
  return hours < 48
    ? t('cloudBots.board.hours', '{{count}} h', { count: hours })
    : t('cloudBots.board.days', '{{count}} days', { count: Math.floor(hours / 24) })
}

/** The attempt in words, leaving out what the task's own state already says. */
export function cloudBotAttemptLine(task: BoardTask, now: number, t: Translate): string | null {
  const attempt = task.attempt
  if (!attempt) {
    return null
  }
  const sameAsTask =
    (attempt.state === 'running' && task.state === 'running') ||
    (attempt.state === 'succeeded' && (task.state === 'succeeded' || task.state === 'no_code'))
  const parts = [
    attempt.no > 1 ? t('cloudBots.board.attemptNo', 'attempt {{no}}', { no: attempt.no }) : null,
    sameAsTask ? null : cloudBotAttemptLabel(attempt.state, t),
    attempt.startedAt ? durationBetween(attempt.startedAt, attempt.endedAt ?? now, t) : null,
    cloudBotSandboxLabel(attempt.sandboxState, t)
  ]
  const line = parts.filter(Boolean).join(' · ')
  return line || null
}
