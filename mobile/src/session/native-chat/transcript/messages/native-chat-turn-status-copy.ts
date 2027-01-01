import type { Translate } from '../../../../i18n/mobile-i18n'
import type {
  AgentSessionTurnBackgroundWaitActivity,
  AgentSessionTurnRetryActivity
} from '../../../../../../src/shared/agent-session/agent-session-wire'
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
  const value0 = formatMobileNativeChatDuration(input.workedSeconds ?? input.elapsedSeconds, t)
  switch (key) {
    case 'workingFor':
      return t('chat.turnStatus.workingFor', 'Working for {{value0}}', { value0 })
    case 'workedFor':
      return t('chat.turnStatus.workedFor', 'Worked for {{value0}}', { value0 })
    case 'interruptedAfter':
      return t('chat.turnStatus.interruptedAfter', 'Interrupted after {{value0}}', { value0 })
    case 'failedAfter':
      return t('chat.turnStatus.failedAfter', 'Failed after {{value0}}', { value0 })
  }
}

function formatMobileRetryStatusLabel(
  retry: AgentSessionTurnRetryActivity,
  remainingSeconds: number,
  t: Translate
): string {
  const label = localizedMobileRetryStatus(retry, remainingSeconds, t)
  return typeof retry.attempt === 'number' && retry.attempt > 0 && retry.maxAttempts === undefined
    ? t('chat.turnStatus.retryWithAttemptNumber', '{{label}} (#{{attempt}})', {
        label,
        attempt: retry.attempt
      })
    : label
}

function localizedMobileRetryStatus(
  retry: AgentSessionTurnRetryActivity,
  remainingSeconds: number,
  t: Translate
): string {
  const { key, params } = describeNativeChatRetryStatus(retry, remainingSeconds, (seconds) =>
    formatMobileNativeChatDuration(seconds, t)
  )
  switch (key) {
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
    case 'connectionProblemRetryingInAttempts':
      return t(
        'chat.turnStatus.connectionProblemRetryingInAttempts',
        'Connection problem · retrying in {{duration}} ({{attempt}}/{{maxAttempts}})',
        params
      )
    case 'connectionProblemRetryingIn':
      return t(
        'chat.turnStatus.connectionProblemRetryingIn',
        'Connection problem · retrying in {{duration}}',
        params
      )
    case 'connectionProblemRetryingAttempts':
      return t(
        'chat.turnStatus.connectionProblemRetryingAttempts',
        'Connection problem · retrying ({{attempt}}/{{maxAttempts}})',
        params
      )
    case 'connectionProblemRetrying':
      return t('chat.turnStatus.connectionProblemRetrying', 'Connection problem · retrying')
    case 'temporaryErrorRetryingInAttempts':
      return t(
        'chat.turnStatus.temporaryErrorRetryingInAttempts',
        'Temporary error · retrying in {{duration}} ({{attempt}}/{{maxAttempts}})',
        params
      )
    case 'temporaryErrorRetryingIn':
      return t(
        'chat.turnStatus.temporaryErrorRetryingIn',
        'Temporary error · retrying in {{duration}}',
        params
      )
    case 'temporaryErrorRetryingAttempts':
      return t(
        'chat.turnStatus.temporaryErrorRetryingAttempts',
        'Temporary error · retrying ({{attempt}}/{{maxAttempts}})',
        params
      )
    case 'temporaryErrorRetrying':
      return t('chat.turnStatus.temporaryErrorRetrying', 'Temporary error · retrying')
    case 'temporaryErrorWithHttpStatusRetryingInAttempts':
      return t(
        'chat.turnStatus.temporaryErrorWithHttpStatusRetryingInAttempts',
        'Temporary error · retrying in {{duration}} ({{attempt}}/{{maxAttempts}}) (HTTP {{httpStatus}})',
        params
      )
    case 'temporaryErrorWithHttpStatusRetryingIn':
      return t(
        'chat.turnStatus.temporaryErrorWithHttpStatusRetryingIn',
        'Temporary error · retrying in {{duration}} (HTTP {{httpStatus}})',
        params
      )
    case 'temporaryErrorWithHttpStatusRetryingAttempts':
      return t(
        'chat.turnStatus.temporaryErrorWithHttpStatusRetryingAttempts',
        'Temporary error · retrying ({{attempt}}/{{maxAttempts}}) (HTTP {{httpStatus}})',
        params
      )
    case 'temporaryErrorWithHttpStatusRetrying':
      return t(
        'chat.turnStatus.temporaryErrorWithHttpStatusRetrying',
        'Temporary error · retrying (HTTP {{httpStatus}})',
        params
      )
  }
}

export function formatMobileBackgroundWaitLabel(
  wait: AgentSessionTurnBackgroundWaitActivity,
  t: Translate
): string {
  const { subagents, backgroundTasks, commandsOnly } = wait
  if (subagents > 0 && backgroundTasks > 0) {
    const first = t('chat.liveLine.waitingOnSubagentPart', '{{count}} subagents', {
      count: subagents,
      defaultValue_one: '{{count}} subagent'
    })
    const second = commandsOnly
      ? t('chat.liveLine.waitingOnCommandPart', '{{count}} commands', {
          count: backgroundTasks,
          defaultValue_one: '{{count}} command'
        })
      : t('chat.liveLine.waitingOnTaskPart', '{{count}} background tasks', {
          count: backgroundTasks,
          defaultValue_one: '{{count}} background task'
        })
    return t('chat.liveLine.waitingOnCombined', 'Waiting on {{first}} and {{second}}', {
      first,
      second
    })
  }
  if (subagents > 0) {
    return t('chat.liveLine.waitingOnSubagents', 'Waiting on {{count}} subagents', {
      count: subagents,
      defaultValue_one: 'Waiting on {{count}} subagent'
    })
  }
  if (commandsOnly) {
    return t('chat.liveLine.waitingOnCommands', 'Waiting on {{count}} commands', {
      count: backgroundTasks,
      defaultValue_one: 'Waiting on {{count}} command'
    })
  }
  return t('chat.liveLine.waitingOnTasks', 'Waiting on {{count}} background tasks', {
    count: backgroundTasks,
    defaultValue_one: 'Waiting on {{count}} background task'
  })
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
  if (label.source === 'backgroundWait') {
    return formatMobileBackgroundWaitLabel(label.backgroundWait, t)
  }
  if (label.source === 'waiting') {
    return t('chat.turnStatus.waitingFor', 'Waiting for {{agent}}…', { agent: label.agentName })
  }
  if (label.source === 'compacting') {
    return t('chat.turnStatus.compacting', 'Compacting context…')
  }
  return label.source === 'activity' ? label.text : nativeChatTurnStatusCopy(t)[label.key]
}

export function nativeChatTurnStatusCopy(t: Translate) {
  return {
    thinking: t('chat.turnStatus.thinking', 'Thinking'),
    working: t('chat.turnStatus.working', 'Working…'),
    stopping: t('chat.turnStatus.stopping', 'Stopping…'),
    queueAfterStop: t('chat.turnStatus.queueAfterStop', 'Queue a message to run after the stop'),
    sendAfterStop: t('chat.turnStatus.sendAfterStop', 'Send a message to run after the stop'),
    toggleDetails: t('chat.turnStatus.toggleDetails', 'Toggle turn details'),
    responding: t('chat.turnStatus.responding', 'Agent is responding')
  }
}
