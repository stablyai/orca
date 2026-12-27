// As the desktop's GhSignedOutLine: the one line a GitHub surface adds while gh is signed out on the
// computer the bot runs on.
import { Text, View } from 'react-native'
import { MobileSourceCopyButton } from '../../components/code-presentation/MobileSourceCopyButton'
import { LIST_ROW_PADDING } from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'

export const GH_AUTH_LOGIN = 'gh auth login'

export function MobileGhSignedOutLine({
  host
}: {
  /** The computer's name: on the phone, "this computer" would be the phone. */
  host: string
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <View style={styles.line}>
      <View style={styles.dot} />
      <Text style={styles.text}>
        {t(
          'bots.github.ghSignedOut.line',
          'gh is signed out on {{host}}. Run gh auth login there.',
          {
            host
          }
        )}
      </Text>
      <MobileSourceCopyButton
        text={GH_AUTH_LOGIN}
        accessibilityLabel={t('bots.github.ghSignedOut.copy', 'Copy {{text}}', {
          text: GH_AUTH_LOGIN
        })}
      />
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  line: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm - 2,
    // As SettingsNote.
    paddingHorizontal: LIST_ROW_PADDING,
    paddingTop: spacing.sm
  },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.statusAmber },
  text: { flexShrink: 1, fontSize: 13, lineHeight: 18, color: colors.textSecondary }
}))
