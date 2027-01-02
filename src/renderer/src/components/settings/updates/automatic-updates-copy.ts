import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { AutomaticUpdateMode } from '#shared/updater/automatic-update-mode'

export function getAutomaticUpdatesSettingCopy(t: Translate = translate) {
  return {
    title: t('settings.automaticUpdates.title', 'Update behavior'),
    description: t(
      'settings.automaticUpdates.description',
      'Check for updates in the background, install eligible updates automatically or turn updates off.'
    )
  }
}

export function getAutoRestartAfterUpdateSettingCopy(t: Translate = translate) {
  return {
    title: t(
      'settings.automaticUpdates.autoRestartWhenIdleTitle',
      'Restart automatically when idle'
    ),
    description: t(
      'settings.automaticUpdates.autoRestartWhenIdleDescription',
      'Restart after a downloaded update when nothing would be interrupted. Retries later if work is active.'
    )
  }
}

export function getAutomaticUpdateModeLabel(
  mode: AutomaticUpdateMode,
  t: Translate = translate
): string {
  switch (mode) {
    case 'off':
      return t('settings.automaticUpdates.modeOff', 'Off')
    case 'notify':
      return t('settings.automaticUpdates.modeNotify', 'Check')
    case 'auto':
      return t('settings.automaticUpdates.modeAuto', 'Install')
  }
}

export function getAutomaticUpdateModeDescription(
  mode: AutomaticUpdateMode,
  t: Translate = translate
): string {
  switch (mode) {
    case 'off':
      return t(
        'settings.automaticUpdates.modeOffDescription',
        'No background checks. Check manually anytime.'
      )
    case 'notify':
      return t(
        'settings.automaticUpdates.modeNotifyDescription',
        'Checks in the background and notifies you when an update is ready.'
      )
    case 'auto':
      return t(
        'settings.automaticUpdates.modeAutoDescription',
        'Downloads eligible updates and restarts to install them automatically.'
      )
  }
}
