import { ArrowUp, MessageSquareText } from 'lucide-react-native'
import { Pressable, Text, View } from 'react-native'
import { MobileStateView } from '../components/feedback/MobileStateView'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { pressedStyle, radii, spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { useNewTaskOffer } from './new-task-offer'

/** Beside Home's list with nothing opened: a place to start the next task. */
export function NothingBeside() {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const offer = useNewTaskOffer()
  if (!offer) {
    return (
      <MobileStateView
        icon={MessageSquareText}
        title={t('home.beside.nothingOpen', 'Nothing open')}
        message={t('home.beside.pickFromList', 'Pick something from the list to open it here.')}
      />
    )
  }
  const placeholder = t('newWorkspace.launcher.promptOrBot', 'Describe a task, or @ a bot')
  return (
    <View style={styles.side}>
      <Text style={styles.title} accessibilityRole="header">
        {offer.calm
          ? t('home.beside.allClear', 'All clear. What’s next?')
          : t('home.beside.whatsNext', 'What’s next?')}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={placeholder}
        onPress={offer.onNew}
        style={({ pressed }) => [styles.box, pressed && pressedStyle]}
      >
        <Text style={styles.placeholder}>{placeholder}</Text>
        <View style={styles.send}>
          <ArrowUp size={20} color={colors.onAccent} strokeWidth={2.25} />
        </View>
      </Pressable>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  side: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xl,
    paddingHorizontal: spacing.xl,
    // Optically centred: the rail and the home indicator weigh down the bottom.
    paddingBottom: spacing.xxl
  },
  title: { ...type.homeTabTitle, color: colors.textPrimary, textAlign: 'center' },
  box: {
    width: '100%',
    maxWidth: 440,
    minHeight: 124,
    justifyContent: 'space-between',
    padding: spacing.md,
    borderRadius: radii.surface,
    borderCurve: 'continuous',
    borderWidth: 1,
    borderColor: colors.composerBorder,
    backgroundColor: colors.composerSurface
  },
  placeholder: { ...type.body, color: colors.textMuted, padding: spacing.xs },
  send: {
    width: 38,
    height: 38,
    borderRadius: radii.pill,
    alignSelf: 'flex-end',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentBlue
  }
}))
