import { createContext, useContext } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { X, type LucideIcon } from 'lucide-react-native'
import { paddedIconButton } from '../../../components/code-presentation/MobileSourceCopyButton'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { feedback, pressedStyle, radii, spacing, type } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useSystemTextScale } from '../../../theme/use-system-text-scale'
import { COMPOSER_INSET_TOP } from '../composer/field/mobile-native-chat-composer-styles'
import { useNativeChatFontScale } from '../preferences/native-chat-text-settings'
import { chatRowType } from '../transcript/messages/mobile-native-chat-message-styles'

export type MobileNativeChatStateCardAction = {
  label: string
  onPress: () => void
  disabled?: boolean
  accessibilityHint?: string
}

/** Set above the message box. A failure is said in the card that is up, whose own sentence then returns. */
export const MobileNativeChatStateDockContext = createContext<{
  error: string | null
  onDismissError?: () => void
} | null>(null)

/** False while the card above the message box is free for a usage limit, which the chat's row then leaves to it. */
export const MobileNativeChatStateCardTakenContext = createContext(true)

/** The one card above the message box: a sign, a sentence and what you can do about it. */
export function MobileNativeChatStateCard({
  icon: Icon,
  text,
  actions: offered,
  onOpen
}: {
  icon: LucideIcon
  text: string
  /** One sits beside the sentence; two go below it, the main one first. */
  actions?: readonly (MobileNativeChatStateCardAction | null | false)[]
  /** A tap on the sentence: the full story. */
  onOpen?: () => void
}): React.JSX.Element {
  const [main, second] = (offered ?? []).filter((action) => action !== null && action !== false)
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const fontScale = useNativeChatFontScale()
  const systemScale = useSystemTextScale()
  const dock = useContext(MobileNativeChatStateDockContext)
  const error = dock?.error ?? null
  const words = chatRowType(fontScale)
  const below = second !== undefined
  return (
    <View style={[styles.card, !below && styles.centred]}>
      <View style={below && { height: words.lineHeight * systemScale, justifyContent: 'center' }}>
        <Icon size={18} strokeWidth={1.9} color={colors.textSecondary} />
      </View>
      <View style={styles.body}>
        <Text
          style={[
            styles.text,
            words,
            { flexBasis: below ? '100%' : 130 * fontScale * systemScale }
          ]}
          accessibilityRole={onOpen ? 'button' : undefined}
          onPress={onOpen}
        >
          {error ?? text}
        </Text>
        {main ? (
          <View style={styles.actions}>
            <StateCardButton action={main} />
            {second ? <StateCardButton action={second} plain /> : null}
          </View>
        ) : null}
      </View>
      {error && dock?.onDismissError ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('chat.sendError.dismiss', 'Dismiss')}
          onPress={dock.onDismissError}
          style={({ pressed }) => [paddedIconButton, pressed && pressedStyle]}
        >
          <X size={16} color={colors.textMuted} />
        </Pressable>
      ) : null}
    </View>
  )
}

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
  // On the composer's edges, 8pt over it, as the queue card is.
  card: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginHorizontal: spacing.lg,
    marginTop: spacing.xs,
    marginBottom: spacing.sm - COMPOSER_INSET_TOP,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md,
    borderRadius: radii.group,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.composerBorder,
    backgroundColor: colors.chatPanel
  },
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
    minHeight: 32,
    justifyContent: 'center',
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.md,
    borderRadius: radii.button,
    backgroundColor: colors.translucentFill
  },
  plainButton: { backgroundColor: 'transparent' },
  disabled: { opacity: feedback.disabledOpacity },
  label: { ...type.buttonCompact, color: colors.textPrimary },
  plainLabel: { color: colors.textSecondary }
}))
