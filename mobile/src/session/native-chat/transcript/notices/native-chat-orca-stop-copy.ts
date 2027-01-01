import type { NativeChatOrcaStopSay } from '#shared/native-chat/transcript/continuation/native-chat-orca-stop-words'
import type { Translate } from '../../../../i18n/mobile-i18n'

export function nativeChatOrcaStopSay(t: Translate): NativeChatOrcaStopSay {
  return (id, machine) => {
    const copy = {
      update: () =>
        t(
          'chat.orcaStop.update',
          'The app on {{machine}} restarted for an update while this response was in progress.',
          { machine }
        ),
      quit: () =>
        t(
          'chat.orcaStop.quit',
          'The app on {{machine}} was closed while this response was in progress.',
          { machine }
        ),
      crash: () =>
        t(
          'chat.orcaStop.crash',
          'The app on {{machine}} restarted while this response was in progress.',
          { machine }
        ),
      reboot: () =>
        t('chat.orcaStop.reboot', '{{machine}} restarted while this response was in progress.', {
          machine
        }),
      rebootUnnamed: () =>
        t(
          'chat.orcaStop.rebootUnnamed',
          'The remote server restarted while this response was in progress.'
        ),
      remote: () =>
        t(
          'chat.orcaStop.remote',
          'The app on {{machine}} stopped while this response was in progress.',
          { machine }
        ),
      move: () => t('chat.orcaStop.move', 'The chat moved during this response.'),
      canContinue: () => t('chat.orcaStop.canContinue', 'You can continue in this conversation.'),
      unnamedServer: () => t('chat.orcaStop.unnamedServer', 'the remote server')
    }
    return copy[id]()
  }
}
