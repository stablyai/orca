import type { ConfirmationDialogOptions } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { translate } from '@/i18n/i18n'

export function queuedSpeedConfirmation(current: 'fast' | 'standard'): ConfirmationDialogOptions {
  const fast = current === 'fast'
  return {
    title: translate('queuedSpeed.title', 'Send at the current speed?'),
    description: fast
      ? translate(
          'queuedSpeed.fastDescription',
          'This message is queued for Standard. Sending it now uses Fast for this turn only. Your next turn keeps its selected speed.'
        )
      : translate(
          'queuedSpeed.standardDescription',
          'This message is queued for Fast. Sending it now uses Standard for this turn only. Your next turn keeps its selected speed.'
        ),
    confirmLabel: fast
      ? translate('queuedSpeed.sendFast', 'Send now with Fast')
      : translate('queuedSpeed.sendStandard', 'Send now with Standard'),
    cancelLabel: translate('queuedSpeed.keep', 'Keep queued'),
    initialFocus: 'cancel',
    ignoresOpeningGesture: 'buttons'
  }
}
