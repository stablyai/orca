import { useEffect, useRef, useState } from 'react'
import { HatGlasses } from 'lucide-react-native'
import { Pressable, Text, View, type StyleProp, type ViewStyle } from 'react-native'
import { COMPOSER_CONTROL_HIT_SLOP } from '../../../components/composer-input/composer-input-styles'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { feedback, radii, spacing, typography } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'

export function MobileTerminalImeLearningButton({
  requested,
  disabled,
  onPress,
  buttonStyle
}: {
  requested: boolean
  disabled: boolean
  onPress: () => 'changed' | 'composing' | 'focused'
  buttonStyle: StyleProp<ViewStyle>
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(sheet)
  const colors = useMobileColors()
  const label = t('session.commandDock.imeLearningRequest', 'Pause keyboard learning')
  const hint = t(
    'session.commandDock.imeLearningHint',
    'This asks your keyboard not to learn from this input. Some keyboards may ignore it.'
  )
  const editingHint = t(
    'session.commandDock.imeLearningCloseKeyboard',
    'Hide the keyboard using the toolbar button before switching.'
  )
  const composingHint = t(
    'session.commandDock.imeLearningFinishComposition',
    'Finish converting the current text, then tap again.'
  )
  const [shownHint, setShownHint] = useState<'about' | 'focused' | 'composing' | null>(null)
  const hintTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(hintTimer.current), [])
  const showHint = (kind: 'about' | 'focused' | 'composing') => {
    clearTimeout(hintTimer.current)
    setShownHint(kind)
    hintTimer.current = setTimeout(() => setShownHint(null), 6500)
  }
  const message =
    shownHint === 'composing' ? composingHint : shownHint === 'focused' ? editingHint : hint

  return (
    <View style={shownHint !== null && !disabled && styles.hintAnchor}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}. ${hint}`}
        aria-pressed={requested}
        disabled={disabled}
        tabIndex={0}
        hitSlop={COMPOSER_CONTROL_HIT_SLOP}
        onPress={() => {
          const result = onPress()
          if (result === 'changed') {
            setShownHint(null)
          } else {
            showHint(result)
          }
        }}
        onLongPress={() => showHint('about')}
        style={({ pressed }) => [
          buttonStyle,
          requested && styles.requested,
          disabled && styles.disabled,
          pressed && styles.pressed
        ]}
      >
        <View pointerEvents="none" aria-hidden>
          <HatGlasses size={18} color={requested ? colors.accentBlue : colors.textMuted} />
        </View>
      </Pressable>
      {shownHint !== null && !disabled && (
        <View aria-hidden pointerEvents="none" style={styles.hint}>
          <Text style={styles.hintTitle}>{label}</Text>
          <Text style={styles.hintText}>{message}</Text>
        </View>
      )}
    </View>
  )
}

const sheet = themedStyleSheet((colors) => ({
  hintAnchor: {
    zIndex: 1
  },
  requested: {
    backgroundColor: colors.composerControl
  },
  pressed: {
    opacity: feedback.pressedOpacity
  },
  disabled: {
    opacity: feedback.disabledOpacity
  },
  hint: {
    position: 'absolute',
    end: 0,
    bottom: '100%',
    marginBottom: spacing.sm,
    width: 224,
    padding: spacing.md,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.composerBorder,
    backgroundColor: colors.composerSurface,
    gap: spacing.xs
  },
  hintTitle: {
    color: colors.textPrimary,
    fontSize: typography.metaSize,
    fontWeight: '600'
  },
  hintText: {
    color: colors.textPrimary,
    fontSize: typography.metaSize
  }
}))
