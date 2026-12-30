import type { Translate } from '@/i18n/use-translate'
import { translate } from '@/i18n/i18n'
import { NATIVE_CHAT_ORCA_STOP_COPY as COPY } from '../../../../../../shared/native-chat/transcript/continuation/native-chat-orca-stop-words'
import type { AgentSessionOrcaStopCause } from '../../../../../../shared/agent-session/lifecycle/stopping/agent-session-orca-stop'
import { joinSentences } from '../../../../../../shared/text/sentence-joining'
import type { NativeChatNoticeWords } from './native-chat-notice-words'

export function nativeChatUnnamedServerText(): string {
  return translate('components.native-chat.notices.orcaStopUnnamedServer', COPY.unnamedServer)
}

function stopTitle(cause: AgentSessionOrcaStopCause, remoteHost: boolean, t: Translate): string {
  switch (cause) {
    case 'update':
      return t('components.native-chat.notices.stopTitleUpdate', 'Orca restarted for an update')
    case 'crash':
      return t('components.native-chat.notices.stopTitleCrash', 'Orca stopped unexpectedly')
    case 'reboot':
      return remoteHost
        ? t('components.native-chat.notices.stopTitleServerReboot', 'The remote server restarted')
        : t('components.native-chat.notices.stopTitleReboot', 'Your computer restarted')
    case 'quit':
      // A remote stop may be the server's or a shared desktop's quit; "stopped" is true of both.
      return remoteHost
        ? t('components.native-chat.notices.stopTitleRemote', 'Orca stopped')
        : t('components.native-chat.notices.stopTitleQuit', 'Orca was closed')
  }
}

export function nativeChatOrcaStopWords(
  stop: { cause: AgentSessionOrcaStopCause; continued: boolean },
  host: { machine: string; remoteHost: boolean; continueAvailable: boolean },
  t: Translate
): NativeChatNoticeWords & { title: string } {
  return {
    title: stopTitle(stop.cause, host.remoteHost, t),
    detail: joinSentences([
      t(
        'components.native-chat.notices.stopDetail',
        'This response was interrupted on {{machine}}.',
        { machine: host.machine }
      ),
      stop.continued
        ? t(
            'components.native-chat.notices.stopDetailContinued',
            'Orca asked the agent to continue.'
          )
        : host.continueAvailable
          ? ''
          : t('components.native-chat.notices.orcaStopCanContinue', COPY.canContinue)
    ])
  }
}
