import { translate } from '@/i18n/i18n'
import {
  NATIVE_CHAT_ORCA_STOP_COPY as COPY,
  type NativeChatOrcaStopCopyId,
  type NativeChatOrcaStopSay
} from '../../../../../../shared/native-chat/transcript/continuation/native-chat-orca-stop-words'

const PIECES: Record<NativeChatOrcaStopCopyId, (machine: string | undefined) => string> = {
  update: (machine) =>
    translate('components.native-chat.notices.orcaStopUpdate', COPY.update, { machine }),
  quit: (machine) =>
    translate('components.native-chat.notices.orcaStopQuit', COPY.quit, { machine }),
  crash: (machine) =>
    translate('components.native-chat.notices.orcaStopCrash', COPY.crash, { machine }),
  reboot: (machine) =>
    translate('components.native-chat.notices.orcaStopReboot', COPY.reboot, { machine }),
  rebootUnnamed: () =>
    translate('components.native-chat.notices.orcaStopRebootUnnamed', COPY.rebootUnnamed),
  remote: (machine) =>
    translate('components.native-chat.notices.orcaStopRemote', COPY.remote, { machine }),
  move: () => translate('components.native-chat.notices.orcaStopMove', COPY.move),
  canContinue: () =>
    translate('components.native-chat.notices.orcaStopCanContinue', COPY.canContinue),
  unnamedServer: () =>
    translate('components.native-chat.notices.orcaStopUnnamedServer', COPY.unnamedServer)
}

export const sayNativeChatOrcaStopTranslated: NativeChatOrcaStopSay = (id, machine) =>
  PIECES[id](machine)
