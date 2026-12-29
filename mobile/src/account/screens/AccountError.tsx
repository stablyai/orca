import { useEffect } from 'react'
import { AccessibilityInfo, Text } from 'react-native'
import { hostOs } from '../../platform/host-os'
import { settingsScreenStylesSheet } from '../../settings/settings-screen-frame'
import { useThemedStyles } from '../../theme/themed-styles'
import { accountTextStylesSheet } from './account-text-styles'

/** A failure in one line on the screen itself, read aloud as it appears. */
export function AccountError({ message, centred = false }: { message: string; centred?: boolean }) {
  const noteStyles = useThemedStyles(settingsScreenStylesSheet)
  const text = useThemedStyles(accountTextStylesSheet)
  useEffect(() => {
    // Android reads the live region; iOS has none.
    if (hostOs() === 'ios') {
      AccessibilityInfo.announceForAccessibility(message)
    }
  }, [message])
  return (
    <Text
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={[noteStyles.note, noteStyles.noteError, centred && text.centred]}
    >
      {message}
    </Text>
  )
}
