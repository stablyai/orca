import type { Translate } from '../../../../i18n/mobile-i18n'
import type { AgentSessionTurnRetryActivity } from '../../../../../../src/shared/agent-session/agent-session-wire'
import { describeNativeChatRetryStatus } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-retry-status'
import {
  describeNativeChatActiveTurnLabel,
  describeNativeChatTurnStatus
} from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-status'

export function formatMobileNativeChatDuration(seconds: number, t: Translate): string {
  const totalSeconds = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0
  if (totalSeconds < 60) {
    const count = totalSeconds
    return count === 1
      ? t('chat.turnStatus.seconds_one', '{{count}}s', { count })
      : t('chat.turnStatus.seconds_other', '{{count}}s', { count })
  }
  const minutes = Math.floor(totalSeconds / 60)
  const remainingSeconds = totalSeconds % 60
  return minutes < 60
    ? t('chat.turnStatus.minutesSeconds', '{{minutes}}m {{seconds}}s', {
        minutes,
        seconds: remainingSeconds
      })
    : t('chat.turnStatus.hoursMinutesSeconds', '{{hours}}h {{minutes}}m {{seconds}}s', {
        hours: Math.floor(minutes / 60),
        minutes: minutes % 60,
        seconds: remainingSeconds
      })
}

export function formatMobileNativeChatTurnStatusLabel(
  input: Parameters<typeof describeNativeChatTurnStatus>[0],
  t: Translate
): string {
  const { key } = describeNativeChatTurnStatus(input)
  const duration = formatMobileNativeChatDuration(input.workedSeconds ?? input.elapsedSeconds, t)
  return nativeChatTurnStatusCopy(t, duration)[key]
}

function formatMobileRetryStatusLabel(
  retry: AgentSessionTurnRetryActivity,
  remainingSeconds: number,
  t: Translate
): string {
  const described = describeNativeChatRetryStatus(retry, remainingSeconds)
  const duration =
    remainingSeconds > 0 ? formatMobileNativeChatDuration(remainingSeconds, t) : undefined
  const params = {
    ...(duration !== undefined ? { duration } : {}),
    ...(described.attempt !== undefined ? { attempt: described.attempt } : {}),
    ...(described.maxAttempts !== undefined ? { maxAttempts: described.maxAttempts } : {})
  }
  switch (described.key) {
    case 'rateLimitedRetryingInAttempts':
      return t(
        'chat.turnStatus.rateLimitedRetryingInAttempts',
        'Rate limited · retrying in {{duration}} ({{attempt}}/{{maxAttempts}})',
        params
      )
    case 'rateLimitedRetryingIn':
      return t(
        'chat.turnStatus.rateLimitedRetryingIn',
        'Rate limited · retrying in {{duration}}',
        params
      )
    case 'rateLimitedRetryingAttempts':
      return t(
        'chat.turnStatus.rateLimitedRetryingAttempts',
        'Rate limited · retrying ({{attempt}}/{{maxAttempts}})',
        params
      )
    case 'rateLimitedRetrying':
      return t('chat.turnStatus.rateLimitedRetrying', 'Rate limited · retrying')
    case 'serverBusyRetryingInAttempts':
      return t(
        'chat.turnStatus.serverBusyRetryingInAttempts',
        'Server busy · retrying in {{duration}} ({{attempt}}/{{maxAttempts}})',
        params
      )
    case 'serverBusyRetryingIn':
      return t(
        'chat.turnStatus.serverBusyRetryingIn',
        'Server busy · retrying in {{duration}}',
        params
      )
    case 'serverBusyRetryingAttempts':
      return t(
        'chat.turnStatus.serverBusyRetryingAttempts',
        'Server busy · retrying ({{attempt}}/{{maxAttempts}})',
        params
      )
    case 'serverBusyRetrying':
      return t('chat.turnStatus.serverBusyRetrying', 'Server busy · retrying')
  }
}

export function formatMobileNativeChatActiveTurnLabel(
  input: Parameters<typeof describeNativeChatActiveTurnLabel>[0],
  t: Translate,
  remainingRetrySeconds = 0
): string {
  const label = describeNativeChatActiveTurnLabel(input)
  if (label.source === 'retry') {
    return formatMobileRetryStatusLabel(label.retry, remainingRetrySeconds, t)
  }
  if (label.source === 'waiting') {
    return t('chat.turnStatus.waitingFor', 'Waiting for {{agent}}…', { agent: label.agentName })
  }
  if (label.source === 'compacting') {
    return t('chat.turnStatus.compacting', 'Compacting context…')
  }
  if (label.source === 'backgroundWait') {
    return t(
      'chat.turnStatus.waitingForBackgroundTasks',
      'Waiting for {{count}} background tasks…',
      {
        defaultValue_one: 'Waiting for {{count}} background task…',
        count: label.count
      }
    )
  }
  return label.source === 'activity' ? label.text : nativeChatTurnStatusCopy(t)[label.key]
}

export function nativeChatTurnStatusCopy(t: Translate, value0?: string) {
  return {
    thinking: t('chat.turnStatus.thinking', 'Thinking'),
    working: t('chat.turnStatus.working', 'Working…'),
    stopping: t('chat.turnStatus.stopping', 'Stopping…'),
    queueAfterStop: t('chat.turnStatus.queueAfterStop', 'Queue a message to run after the stop'),
    sendAfterStop: t('chat.turnStatus.sendAfterStop', 'Send a message to run after the stop'),
    workingFor: t('chat.turnStatus.workingFor', 'Working for {{value0}}', { value0 }),
    workedFor: t('chat.turnStatus.workedFor', 'Worked for {{value0}}', { value0 }),
    interruptedAfter: t('chat.turnStatus.interruptedAfter', 'Interrupted after {{value0}}', {
      value0
    }),
    failedAfter: t('chat.turnStatus.failedAfter', 'Failed after {{value0}}', { value0 }),
    toggleDetails: t('chat.turnStatus.toggleDetails', 'Toggle turn details'),
    responding: t('chat.turnStatus.responding', 'Agent is responding')
  }
}
