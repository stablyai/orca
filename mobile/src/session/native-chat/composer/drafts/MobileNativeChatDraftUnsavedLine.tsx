import { memo, useEffect } from 'react'
import { AccessibilityInfo, Text, View } from 'react-native'
import { TriangleAlert } from 'lucide-react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { hostOs } from '../../../../platform/host-os'
import { spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

/** Shown inside the composer when the current draft did not fit in storage. */
export const MobileNativeChatDraftUnsavedLine = memo(
  function MobileNativeChatDraftUnsavedLine(): React.JSX.Element {
    const styles = useThemedStyles(stylesSheet)
    const colors = useMobileColors()
    const t = useMobileTranslation()
    const message = t(
      'chat.composer.draftNotSaved',
      "Draft couldn't be saved. It may be lost if you close the app."
    )
    useEffect(() => {
      // Android reads the live region; iOS has none.
      if (hostOs() === 'ios') {
        AccessibilityInfo.announceForAccessibility(message)
      }
    }, [message])
    return (
      <View
        style={styles.line}
        testID="native-chat-draft-unsaved"
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
      >
        <TriangleAlert
          size={15}
          color={colors.statusAmberText}
          strokeWidth={2}
          accessible={false}
          importantForAccessibility="no"
        />
        <Text style={styles.lineText}>{message}</Text>
      </View>
    )
  }
)

const stylesSheet = themedStyleSheet((colors) => ({
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: 22,
    paddingHorizontal: 6,
    marginBottom: spacing.sm
  },
  lineText: {
    ...type.chatMeta,
    flex: 1,
    minWidth: 0,
    color: colors.statusAmberText,
    fontWeight: '500'
  }
}))
