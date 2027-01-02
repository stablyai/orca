import { View } from 'react-native'
import { MobileMarkdown } from '../components/markdown/MobileMarkdown'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import {
  nativeChatFontScale,
  useNativeChatProseText
} from '../session/native-chat/preferences/native-chat-text-settings'
import { radii, spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useSystemTextScale } from '../theme/use-system-text-scale'

const PREVIEW_HEIGHT = 184

/** A real reply at the size, font and spacing being chosen; its height is fixed so the slider stays under the finger. */
export function NativeChatTextPreview({ size }: { size: number }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const prose = useNativeChatProseText(nativeChatFontScale(size))
  const textScale = Math.max(1, useSystemTextScale())
  return (
    <View
      style={[styles.preview, { height: PREVIEW_HEIGHT * textScale }]}
      pointerEvents="none"
      testID="chat-text-preview"
    >
      <MobileMarkdown
        content={t(
          'settings.nativeChatText.sample',
          'The test failed because it read the reply **too early**. It waits now.\n\n- All 42 tests pass\n- Check it with `pnpm test resume`'
        )}
        {...prose}
      />
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  preview: {
    overflow: 'hidden',
    borderRadius: radii.surface,
    backgroundColor: colors.sheetGroup,
    padding: spacing.lg
  }
}))
