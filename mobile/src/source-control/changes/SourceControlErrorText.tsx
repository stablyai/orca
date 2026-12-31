import { Pressable, Text, View, type StyleProp, type TextStyle } from 'react-native'
import { X } from 'lucide-react-native'
import { MobileStateDetails } from '../../components/feedback/MobileStateView'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { describeGitError } from './git-error-description'

/** Why a source control read or action failed: one plain sentence, with Git's words behind Details. */
export function SourceControlErrorText({
  error,
  lead = null,
  failed,
  style,
  onClose
}: {
  error: string
  /** The part of `error` that already says what failed. */
  lead?: string | null
  /** Said for Git output that says nothing plainer. */
  failed?: string
  style: StyleProp<TextStyle>
  onClose?: () => void
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { message, details } = describeGitError(error, t, lead, failed)
  return (
    <View style={styles.row}>
      <View style={styles.words}>
        <Text style={style} accessibilityLiveRegion="polite" selectable>
          {message}
        </Text>
        {details ? (
          // Another failure starts closed.
          <MobileStateDetails key={error} details={details} style={styles.details} />
        ) : null}
      </View>
      {onClose ? (
        <Pressable
          style={({ pressed }) => [styles.close, pressed && styles.closePressed]}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={t('common.close', 'Close')}
        >
          <X size={16} color={colors.textSecondary} strokeWidth={2.2} />
        </Pressable>
      ) : null}
    </View>
  )
}

const CLOSE_TARGET = 44

const stylesSheet = themedStyleSheet((colors) => ({
  row: { flexDirection: 'row', alignItems: 'flex-start' },
  words: { flex: 1, minWidth: 0 },
  details: { maxWidth: undefined, textAlign: 'left' },
  // A full target that hangs over the words' own spacing instead of adding to the row.
  close: {
    width: CLOSE_TARGET,
    height: CLOSE_TARGET,
    marginRight: -(CLOSE_TARGET - 16) / 2,
    marginVertical: -spacing.xs,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: CLOSE_TARGET / 2
  },
  closePressed: { backgroundColor: colors.translucentFill }
}))
