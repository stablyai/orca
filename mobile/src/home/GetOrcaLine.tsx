import { Pressable, Text } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileCopyFeedback } from '../platform/clipboard/use-mobile-copy-feedback'
import { triggerError } from '../platform/haptics/haptics'
import { pressedStyle, spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'

const DOWNLOAD_URL = 'https://orca.dev/download'

/** For someone who found the app first: where Orca for the computer is; a tap copies the link to send there. */
export function GetOrcaLine() {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const { copyText, copiedText, copyAnnouncement } = useMobileCopyFeedback()
  return (
    <>
      <Pressable
        accessibilityRole="button"
        style={({ pressed }) => [styles.line, pressed && pressedStyle]}
        onPress={() => void copyText(DOWNLOAD_URL, triggerError)}
      >
        <Text style={styles.text}>
          {copiedText
            ? t('session.sheets.linkCopied', 'Link copied')
            : t('home.emptyState.getOrca', 'No Orca on your computer yet? Get it at orca.dev')}
        </Text>
      </Pressable>
      {copyAnnouncement}
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  line: { minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.sm },
  text: { ...type.footnote, color: colors.textMuted, textAlign: 'center' }
}))
