import { createContext, useContext } from 'react'
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native'
import { X, type LucideIcon } from 'lucide-react-native'
import { paddedIconButton } from '../../../components/code-presentation/MobileSourceCopyButton'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { feedback, pressedStyle, radii, spacing, type } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useSystemTextScale } from '../../../theme/use-system-text-scale'
import { COMPOSER_INSET_TOP } from '../composer/field/mobile-native-chat-composer-styles'
import { MobileNativeChatQueueAbovePromptContext } from '../lower-region/mobile-native-chat-lower-region-context'
import { useNativeChatFontScale } from '../preferences/native-chat-text-settings'
import { chatRowType } from '../transcript/messages/mobile-native-chat-message-styles'

export type MobileNativeChatStateCardAction = {
  label: string
  onPress: () => void
  disabled?: boolean
  accessibilityHint?: string
}

/** True above the message box, where a notice draws as the state card. */
export const MobileNativeChatDockedContext = createContext(false)

/** The one card above the message box: a sign, a sentence and what you can do about it. */
export function MobileNativeChatStateCard({
  icon: Icon,
  text,
  balanced = false,
  actions: offered,
  onOpen,
  onDismiss
}: {
  icon: LucideIcon
  text: string
  /** Two lines of about the same length, where the platform can. */
  balanced?: boolean
  /** One sits beside the sentence; more go below it, the main one first. */
  actions?: readonly (MobileNativeChatStateCardAction | null | false)[]
  /** A tap on the sentence: the full story. */
  onOpen?: () => void
  onDismiss?: () => void
}): React.JSX.Element {
  const [main, ...rest] = (offered ?? []).filter((action) => action !== null && action !== false)
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const fontScale = useNativeChatFontScale()
  const systemScale = useSystemTextScale()
  const words = chatRowType(fontScale)
  const below = rest.length > 0
  const abovePrompt = useContext(MobileNativeChatQueueAbovePromptContext)
  return (
    <View style={[styles.card, abovePrompt && styles.abovePrompt, !below && styles.centred]}>
      <View style={below && { height: words.lineHeight * systemScale, justifyContent: 'center' }}>
        <Icon size={18} strokeWidth={1.9} color={colors.textSecondary} />
      </View>
      <View style={styles.body}>
        <Text
          style={[
            styles.text,
            words,
            balanced && webBalanced,
            { flexBasis: below ? '100%' : 130 * fontScale * systemScale }
          ]}
          textBreakStrategy={balanced ? 'balanced' : undefined}
          accessibilityRole={onOpen ? 'button' : undefined}
          onPress={onOpen}
        >
          {text}
        </Text>
        {main ? (
          <View style={styles.actions}>
            <StateCardButton action={main} />
            {rest.map((action) => (
              <StateCardButton key={action.label} action={action} plain />
            ))}
          </View>
        ) : null}
      </View>
      {onDismiss ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('chat.sendError.dismiss', 'Dismiss')}
          onPress={onDismiss}
          style={({ pressed }) => [paddedIconButton, pressed && pressedStyle]}
        >
          <X size={16} color={colors.textMuted} />
        </Pressable>
      ) : null}
    </View>
  )
}

const webBalanced: object | false = Platform.OS === 'web' && { textWrap: 'balance' }

/** The main way on is filled; the other is plain. */
function StateCardButton({
  action,
  plain = false
}: {
  action: MobileNativeChatStateCardAction
  plain?: boolean
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityHint={action.accessibilityHint}
      accessibilityState={{ disabled: action.disabled === true }}
      disabled={action.disabled}
      hitSlop={6}
      onPress={action.onPress}
      style={({ pressed }) => [
        styles.button,
        plain && styles.plainButton,
        action.disabled && styles.disabled,
        pressed && pressedStyle
      ]}
    >
      <Text style={[styles.label, plain && styles.plainLabel]}>{action.label}</Text>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  // On the composer's edges, 8pt over it and 8pt under the queue.
  card: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginHorizontal: spacing.lg,
    marginTop: COMPOSER_INSET_TOP,
    marginBottom: spacing.sm - COMPOSER_INSET_TOP,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md,
    borderRadius: radii.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.composerBorder,
    backgroundColor: colors.chatPanel
  },
  // A queue over a prompt leaves its 8pt itself, and a prompt brings no inset of its own.
  abovePrompt: { marginTop: 0, marginBottom: spacing.sm },
  centred: { alignItems: 'center' },
  // A button that no longer fits beside the sentence goes below it.
  body: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm
  },
  text: { flexGrow: 1, flexShrink: 1, minWidth: 0, color: colors.textPrimary },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, maxWidth: '100%' },
  button: {
    maxWidth: '100%',
    flexShrink: 1,
    minHeight: 32,
    justifyContent: 'center',
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.md,
    borderRadius: radii.control,
    backgroundColor: colors.translucentFill
  },
  plainButton: { backgroundColor: 'transparent' },
  disabled: { opacity: feedback.disabledOpacity },
  label: { ...type.buttonCompact, color: colors.textPrimary },
  plainLabel: { color: colors.textSecondary }
}))
