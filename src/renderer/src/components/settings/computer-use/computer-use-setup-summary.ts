import type { Translate } from '@/i18n/use-translate'

export function computerUseSetupSummary(
  {
    checking,
    helperUnavailableReason,
    missingCount
  }: { checking: boolean; helperUnavailableReason: string | null; missingCount: number },
  t: Translate
): { title: string; description: string } {
  if (checking) {
    return {
      title: t(
        'auto.components.settings.computerUseSummary.checkingTitle',
        'Checking Computer Use access.'
      ),
      description: t(
        'auto.components.settings.computerUseSummary.checkingDescription',
        'Orca is checking macOS privacy permissions for the Computer Use helper.'
      )
    }
  }
  if (helperUnavailableReason !== null) {
    return {
      title: t(
        'auto.components.settings.computerUseSummary.unavailableTitle',
        'Computer Use is unavailable.'
      ),
      description: t(
        'auto.components.settings.computerUseSummary.unavailableDescription',
        'Computer Use permissions are unavailable because {{value0}}.',
        { value0: helperUnavailableReason }
      )
    }
  }
  if (missingCount === 0) {
    return {
      title: t('auto.components.settings.computerUseSummary.readyTitle', 'Computer Use is ready.'),
      description: t(
        'auto.components.settings.computerUseSummary.readyDescription',
        'Agents can inspect and operate app windows when you ask.'
      )
    }
  }
  return {
    title: t(
      'auto.components.settings.computerUseSummary.permissionsTitle',
      'Finish setup to use local apps.'
    ),
    description: t(
      'auto.components.settings.computerUseSummary.permissionsRequired',
      '{{value0}} permissions required before agents can operate app windows.',
      {
        value0: missingCount,
        count: missingCount,
        defaultValue_one: '{{value0}} permission required before agents can operate app windows.'
      }
    )
  }
}
