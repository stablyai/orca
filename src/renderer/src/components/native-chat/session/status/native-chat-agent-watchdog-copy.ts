import type { Translate } from '@/i18n/use-translate'
import {
  CHAT_AGENT_RESTART_MAX_ATTEMPTS,
  CHAT_AGENT_RESTART_WINDOW_MS,
  type ChatAgentWatchdogState
} from '#shared/native-chat/agent-presence/chat-agent-watchdog-policy'

/** Why the host's watchdog says the agent left, in one sentence. */
function causeText(state: ChatAgentWatchdogState, agent: string, t: Translate): string {
  const exit = state.exit
  const code = exit?.exitCode ?? ''
  switch (exit?.cause) {
    case 'killed':
      return exit.oom
        ? t(
            'components.native-chat.agentWatchdog.killedOom',
            '{{agent}} was killed because the system ran out of memory.',
            { agent }
          )
        : t(
            'components.native-chat.agentWatchdog.killed',
            '{{agent}} was killed (exit {{code}}).',
            {
              agent,
              code
            }
          )
    case 'crashed':
      return t(
        'components.native-chat.agentWatchdog.crashed',
        '{{agent}} stopped unexpectedly (exit {{code}}).',
        { agent, code }
      )
    case 'clean':
      return t('components.native-chat.agentWatchdog.clean', '{{agent}} exited.', { agent })
    case 'interrupted':
      return t(
        'components.native-chat.agentWatchdog.interrupted',
        '{{agent}} was stopped with Ctrl+C.',
        {
          agent
        }
      )
    case 'gone':
    case undefined:
      return exit?.oom
        ? t(
            'components.native-chat.agentWatchdog.killedOom',
            '{{agent}} was killed because the system ran out of memory.',
            { agent }
          )
        : t('components.native-chat.agentWatchdog.gone', '{{agent}} is no longer running.', {
            agent
          })
  }
}

/** The host's watchdog line: its cause, then what the host does about it. Null while the agent runs. */
export function nativeChatAgentWatchdogText(
  state: ChatAgentWatchdogState | null,
  agent: string,
  t: Translate
): string | null {
  if (!state || state.phase === 'running') {
    return null
  }
  const cause = causeText(state, agent, t)
  if (state.phase === 'restarting') {
    return t(
      'components.native-chat.agentWatchdog.restarting',
      '{{cause}} Resuming it in the same session (try {{attempt}} of {{max}})…',
      {
        cause,
        // A scheduled try is the next one; a running try is already counted.
        attempt: Math.min(
          Math.max(state.attempts.length + (state.nextAttemptAt === undefined ? 0 : 1), 1),
          CHAT_AGENT_RESTART_MAX_ATTEMPTS
        ),
        max: CHAT_AGENT_RESTART_MAX_ATTEMPTS
      }
    )
  }
  if (state.sessionFileMissing) {
    return t(
      'components.native-chat.agentWatchdog.cannotResume',
      "{{cause}} Its session can't be resumed: the history file is gone or belongs to another account.",
      { cause }
    )
  }
  // Only a spent restart budget reads as repeated crashes; a user's stop or a refusal reads as a plain exit.
  if (
    state.phase === 'gave-up' &&
    (state.lastFailure === 'no_resume' ||
      // A refusal on the last attempt is a refusal, not one more stop.
      (state.attempts.length >= CHAT_AGENT_RESTART_MAX_ATTEMPTS &&
        state.lastFailure !== 'held_elsewhere'))
  ) {
    return state.lastFailure === 'no_resume'
      ? t(
          'components.native-chat.agentWatchdog.resumeFailed',
          "{{cause}} Orca couldn't resume its session. Restart with history, or start fresh.",
          { cause }
        )
      : t(
          'components.native-chat.agentWatchdog.gaveUp',
          '{{cause}} Orca tried to restart it {{count}} times in {{minutes}} minutes, then stopped trying.',
          { cause, count: state.attempts.length, minutes: CHAT_AGENT_RESTART_WINDOW_MS / 60_000 }
        )
  }
  return t(
    'components.native-chat.agentWatchdog.exited',
    '{{cause}} Sending is paused so nothing is typed into the shell.',
    { cause }
  )
}
