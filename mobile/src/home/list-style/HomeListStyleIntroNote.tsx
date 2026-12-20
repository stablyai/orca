import { X } from 'lucide-react-native'
import { useEffect } from 'react'
import { Pressable, Text, View } from 'react-native'
import { SwitchRow } from '../../host-screen/workspace-options/workspace-option-rows'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import {
  finishHomeListStyleIntro,
  setHomeListStyle,
  useHomeListSimple,
  useHomeListStyleState
} from './home-list-style'
import { reportHomeListStyleEvent } from './home-list-style-telemetry'

let shownReported = false

/** Once, for a phone still on Classic: offers the Simple rows, and either answer retires it. */
export function HomeListStyleIntroNote() {
  const state = useHomeListStyleState()
  const show = state.style === 'classic' && !state.introDone
  useEffect(() => {
    if (show && !shownReported) {
      shownReported = true
      reportHomeListStyleEvent({ event: 'intro_action', action: 'shown' })
    }
  }, [show])
  return show ? <IntroNoteCard /> : null
}

function IntroNoteCard() {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const dismiss = () => {
    reportHomeListStyleEvent({ event: 'intro_action', action: 'dismissed' })
    finishHomeListStyleIntro()
  }
  const tryIt = () => {
    reportHomeListStyleEvent({ event: 'intro_action', action: 'tried' })
    setHomeListStyle('simple', 'intro_note')
  }
  return (
    <View style={styles.card}>
      <View style={styles.text}>
        <Text style={styles.title}>{t('homeListStyle.intro.title', 'Try the simpler list')}</Text>
        <Text style={styles.body}>
          {t(
            'homeListStyle.intro.body',
            'One line per session and workspace, with less on each row. Switch back any time in the filter sheet.'
          )}
        </Text>
        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            onPress={tryIt}
            style={({ pressed }) => [styles.primary, pressed && styles.pressed]}
          >
            <Text style={styles.primaryLabel}>{t('homeListStyle.intro.try', 'Try it')}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={dismiss}
            style={({ pressed }) => [styles.secondary, pressed && styles.pressed]}
          >
            <Text style={styles.secondaryLabel}>{t('homeListStyle.intro.notNow', 'Not now')}</Text>
          </Pressable>
        </View>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('homeListStyle.intro.notNow', 'Not now')}
        hitSlop={12}
        onPress={dismiss}
        style={({ pressed }) => pressed && styles.pressed}
      >
        <X size={18} color={colors.textMuted} />
      </Pressable>
    </View>
  )
}

/** The lasting switch, in the Sessions filter sheet and Workspace options. */
export function HomeListStyleSwitchRow() {
  const t = useMobileTranslation()
  const simple = useHomeListSimple()
  return (
    <SwitchRow
      label={t('homeListStyle.switch', 'Simple list')}
      detail={t('homeListStyle.switchDetail', 'One line per session and workspace')}
      value={simple}
      onChange={(value) => setHomeListStyle(value ? 'simple' : 'classic', 'options')}
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  card: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    marginHorizontal: spacing.lg,
    marginTop: spacing.xs,
    marginBottom: spacing.sm,
    padding: spacing.md,
    paddingLeft: 14,
    borderRadius: radii.surface,
    backgroundColor: colors.sheetGroup
  },
  text: { flex: 1, minWidth: 0, gap: 2 },
  title: { ...type.rowTitle, fontWeight: '600', color: colors.textPrimary },
  body: { ...type.rowSubtitle, color: colors.textSecondary },
  actions: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  primary: {
    height: 32,
    paddingHorizontal: 14,
    borderRadius: radii.control,
    justifyContent: 'center',
    backgroundColor: colors.accentBlue
  },
  primaryLabel: { ...type.buttonCompact, color: colors.onAccent },
  secondary: {
    height: 32,
    paddingHorizontal: 14,
    borderRadius: radii.control,
    justifyContent: 'center',
    backgroundColor: colors.translucentFill
  },
  secondaryLabel: { ...type.buttonCompact, color: colors.textPrimary },
  pressed: { opacity: 0.7 }
}))
