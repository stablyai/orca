import type { PairingVerificationStage } from '../../../../shared/remote-runtime/pairing/remote-pairing-verification'
import type { Translate } from '@/i18n/use-translate'

export function pairingStageLabel(stage: PairingVerificationStage, t: Translate): string {
  switch (stage) {
    case 'verifying':
      return t('auto.lib.remotePairingCopy.stageVerifying', 'Verifying…')
    case 'saving':
      return t('auto.lib.remotePairingCopy.stageSaving', 'Saving…')
    case 'connecting':
      return t('auto.lib.remotePairingCopy.stageConnecting', 'Connecting…')
  }
}
