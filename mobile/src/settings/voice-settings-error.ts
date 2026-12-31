import { dictationSetupErrorMessage } from '../dictation/mobile-dictation-setup'
import type { Translate } from '../i18n/mobile-i18n'

export type VoiceSettingsError =
  | { message: string }
  | 'loadFailed'
  | 'updateFailed'
  | 'selectModelFailed'
  | 'downloadFailed'
  | 'deleteFailed'
  | 'unreachable'

export function voiceSettingsErrorMessage(
  t: Translate,
  error: VoiceSettingsError | null
): string | null {
  if (error === null) {
    return null
  }
  if (typeof error === 'object') {
    return dictationSetupErrorMessage(error.message, t)
  }
  switch (error) {
    case 'loadFailed':
      return t('settings.voiceSettingsScreen.loadFailed', 'Failed to load voice settings')
    case 'updateFailed':
      return t('settings.voiceSettingsScreen.updateFailed', 'Could not update')
    case 'selectModelFailed':
      return t('settings.voiceSettingsScreen.selectModelFailed', 'Could not select model')
    case 'downloadFailed':
      return t('settings.voiceSettingsScreen.downloadFailed', 'Download failed')
    case 'deleteFailed':
      return t('settings.voiceSettingsScreen.deleteFailed', 'Delete failed')
    case 'unreachable':
      return t('common.loadError.unreachable', "Couldn't reach your computer. Try again.")
  }
}
