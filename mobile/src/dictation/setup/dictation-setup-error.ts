import type { Translate } from '../../i18n/mobile-i18n'
import { dictationSetupErrorMessage } from '../mobile-dictation-setup'

export type DictationSetupError =
  | { message: string }
  | { kind: 'load' }
  | { kind: 'download' }
  | { kind: 'select' | 'update' }
  /** The computer, or the server it reaches, needs a newer Orca for voice setup from a phone. */
  | { kind: 'host-update' }

export function dictationSheetErrorMessage(
  error: Exclude<DictationSetupError, { kind: 'host-update' }>,
  t: Translate
): string {
  if ('message' in error) {
    return dictationSetupErrorMessage(error.message, t)
  }
  switch (error.kind) {
    case 'load':
      return t('components.dictationSetupSheet.loadFailed', 'Failed to load')
    case 'download':
      return t('components.dictationSetupSheet.downloadFailed', 'Download failed')
    case 'select':
      return t('components.dictationSetupSheet.selectFailed', 'Could not select model')
    case 'update':
      return t('components.dictationSetupSheet.updateFailed', 'Could not update')
  }
}
