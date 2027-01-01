import type { Translate } from '@/i18n/use-translate'
import { translate } from '@/i18n/i18n'
import { NATIVE_CHAT_ORCA_STOP_COPY as COPY } from '#shared/native-chat/transcript/continuation/native-chat-orca-stop-words'
import type { AgentSessionOrcaStopCause } from '#shared/agent-session/lifecycle/stopping/agent-session-orca-stop'
import { joinSentences } from '#shared/text/sentence-joining'
import type { NativeChatNoticeWords } from './native-chat-notice-words'

export function nativeChatUnnamedServerText(): string {
  return translate('components.native-chat.notices.orcaStopUnnamedServer', COPY.unnamedServer)
}

function stopWhere(
  cause: Exclude<AgentSessionOrcaStopCause, 'update' | 'reboot' | 'move'>,
  { machine, remoteHost }: { machine: string; remoteHost: boolean },
  t: Translate
): string {
  if (cause === 'crash') {
    // Startup records this cut, so the app is known to have started again.
    return t(
      'components.native-chat.notices.stopDetailRestarted',
      'The app restarted on {{machine}}.',
      { machine }
    )
  }
  // A remote stop may be the server's or a shared desktop's quit; "stopped" is true of both.
  return remoteHost
    ? t('components.native-chat.notices.stopDetailStopped', 'The app stopped on {{machine}}.', {
        machine
      })
    : t('components.native-chat.notices.stopDetailClosed', 'The app was closed on {{machine}}.', {
        machine
      })
}

/** Says what happened without naming or blaming Orca. */
export function nativeChatOrcaStopWords(
  stop: { cause: AgentSessionOrcaStopCause; continued: boolean },
  host: { machine: string | null; remoteHost: boolean; continueAvailable: boolean },
  t: Translate
): NativeChatNoticeWords & { title: string } {
  const { cause, continued } = stop
  const { machine, remoteHost, continueAvailable } = host
  const title =
    cause === 'update'
      ? t('components.native-chat.notices.stopTitleUpdate', 'Restarted for an update')
      : cause === 'reboot'
        ? remoteHost
          ? t('components.native-chat.notices.stopTitleServerReboot', 'The remote server restarted')
          : t('components.native-chat.notices.stopTitleReboot', 'Your computer restarted')
        : t('components.native-chat.notices.stopTitleInterrupted', 'Response interrupted')
  if (cause === 'move') {
    return {
      title,
      detail: t(
        'components.native-chat.notices.stopDetailMoved',
        'The chat moved during this response.'
      )
    }
  }
  const where =
    machine === null
      ? ''
      : cause === 'update' || cause === 'reboot'
        ? t(
            'components.native-chat.notices.stopDetail',
            'This response was interrupted on {{machine}}.',
            { machine }
          )
        : stopWhere(cause, { machine, remoteHost }, t)
  const next = continued
    ? t('components.native-chat.notices.stopDetailContinued', 'The agent was asked to continue.')
    : continueAvailable || machine === null
      ? ''
      : t('components.native-chat.notices.orcaStopCanContinue', COPY.canContinue)
  return { title, detail: joinSentences([where, next]) || undefined }
}
