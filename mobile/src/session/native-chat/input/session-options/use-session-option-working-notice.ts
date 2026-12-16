import { useEffect } from 'react'
import { AccessibilityInfo, Platform } from 'react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'

export function useSessionOptionWorkingNotice(locked: boolean, appliesToFutureTurn: boolean) {
  const t = useMobileTranslation()
  const futureTurn = appliesToFutureTurn
    ? t('chat.sessionOptionPickers.futureMessages', 'Choices apply to future messages.')
    : null
  const announcement = futureTurn
    ? t('chat.sessionOptionPickers.workingWithDescription', 'Agent is working. {{description}}', {
        description: futureTurn
      })
    : locked
      ? t(
          'chat.sessionOptionPickers.workingAnnouncement',
          'Agent is working. Model settings unlock when this turn finishes.'
        )
      : null

  useEffect(() => {
    if (Platform.OS === 'ios' && announcement) {
      // Queued announcements cannot be canceled when the picker closes or changes pages.
      AccessibilityInfo.announceForAccessibilityWithOptions(announcement, { queue: false })
    }
  }, [announcement])

  return futureTurn
}
