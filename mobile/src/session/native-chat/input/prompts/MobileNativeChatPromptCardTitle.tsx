import { createContext, useContext, type ReactNode } from 'react'
import { Platform, Pressable, Text, View, type LayoutChangeEvent } from 'react-native'
import { ChevronDown, X } from 'lucide-react-native'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import { LIST_ROW_PADDING } from '../../../../components/list/ListGroup'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { MOVES_ON } from '../../../../platform/repeat-tap'
import { feedback, pressedStyle, spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { mobileNativeChatAskStylesSheet, PROMPT_CARD_MARK_SLOT } from './MobileNativeChatAsk.styles'

/** Who asks and how many wait, for a card a room shows on behalf of one of several agents. */
export type MobileNativeChatPromptCardHeader = {
  asker?: { face: ReactNode; name: string }
  /** "1 of 2"; pressing it opens the picker of the others. */
  queue?: { position: number; total: number; onPress: () => void }
}

export const MobileNativeChatPromptCardHeaderContext =
  createContext<MobileNativeChatPromptCardHeader | null>(null)

/** The card's title, under its asker line when a room passes one. */
export function MobileNativeChatPromptCardTitle({
  children,
  trailing,
  flush = false,
  onFold,
  onCancel,
  foldDisabled = false,
  pin
}: {
  children: ReactNode
  /** Trailing action beside the title (e.g. an overflow menu button). */
  trailing?: ReactNode
  /** Aligns title and asker row flush with the card's own padding. */
  flush?: boolean
  /** Folds the card into its strip; absent on cards that cannot fold. */
  onFold?: () => void
  /** Skips an async question, which Not now only folds. */
  onCancel?: () => void
  foldDisabled?: boolean
  /** Holds the title at the top of the card's scroll view; a negative `top` lets a tall one's start go. */
  pin?: { top: number; onLayout: (event: LayoutChangeEvent) => void }
}): React.JSX.Element {
  const styles = useThemedStyles(mobileNativeChatAskStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const title = (
    <>
      <PromptCardAskerLine flush={flush} />
      <View style={[styles.titleRow, flush && styles.titleRowFlush]}>
        <View style={styles.titleText}>{children}</View>
        {trailing}
        {onCancel ? (
          <MobilePendingButton
            testID="prompt-card-cancel"
            label={t('common.cancel', 'Cancel')}
            iconOnly
            icon={<X size={16} color={colors.textMuted} />}
            disabled={foldDisabled}
            onPress={onCancel}
            style={[styles.foldButton, styles.cancelButton]}
            spinnerColor={colors.textMuted}
          />
        ) : null}
        {onFold ? (
          <Pressable
            testID="prompt-card-fold"
            accessibilityRole="button"
            accessibilityLabel={t('chat.promptCard.collapse', 'Collapse')}
            accessibilityState={{ expanded: true, disabled: foldDisabled }}
            aria-expanded
            disabled={foldDisabled}
            onPress={onFold}
            style={({ pressed }) => [
              styles.foldButton,
              foldDisabled && { opacity: feedback.disabledOpacity },
              pressed && pressedStyle
            ]}
          >
            <ChevronDown size={16} color={colors.textMuted} />
          </Pressable>
        ) : null}
      </View>
    </>
  )
  return pin ? (
    <View
      style={[styles.pinnedTitle, Platform.OS === 'web' && { top: pin.top }]}
      onLayout={pin.onLayout}
    >
      {title}
    </View>
  ) : (
    title
  )
}

function PromptCardAskerLine({ flush }: { flush: boolean }): React.JSX.Element | null {
  const header = useContext(MobileNativeChatPromptCardHeaderContext)
  const styles = useThemedStyles(headerStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { asker, queue } = header ?? {}
  if (!asker && !queue) {
    return null
  }
  return (
    <View style={[styles.row, flush && styles.rowFlush]}>
      {asker ? (
        <>
          <View style={styles.face}>{asker.face}</View>
          <Text style={styles.text} numberOfLines={1}>
            {t('chat.promptCard.asks', '{{name}} asks', { name: asker.name })}
          </Text>
        </>
      ) : null}
      {queue ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('chat.promptCard.queueLabel', '{{position}} of {{total}} waiting', {
            position: queue.position,
            total: queue.total
          })}
          onPress={queue.onPress}
          style={({ pressed }) => [styles.queue, pressed && pressedStyle]}
        >
          <Text style={[styles.text, styles.count]}>
            {t('chat.promptCard.queue', '{{position}} of {{total}}', {
              position: queue.position,
              total: queue.total
            })}
          </Text>
          <ChevronDown size={14} color={colors.textSecondary} strokeWidth={2.2} />
        </Pressable>
      ) : null}
    </View>
  )
}

/** The card's way out: Not now folds it for later; a card that can't fold offers its cancel as Stop,
 *  since that ends the agent's turn. */
export function MobileNativeChatPromptCardNotNow({
  onFold,
  onCancel,
  pending,
  disabled
}: {
  onFold?: () => void
  onCancel?: () => void
  pending: boolean
  disabled: boolean
}): React.JSX.Element | null {
  const styles = useThemedStyles(mobileNativeChatAskStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const press = onFold ?? onCancel
  if (!press) {
    return null
  }
  const stops = !onFold
  return (
    <MobilePendingButton
      label={stops ? t('chat.promptCard.stop', 'Stop') : t('chat.ask.notNow', 'Not now')}
      accessibilityLabel={stops ? t('chat.stopButton.stopAgent', 'Stop the agent') : undefined}
      pending={pending}
      disabled={disabled}
      onPress={press}
      style={styles.notNow}
      labelStyle={[styles.notNowText, stops && styles.stopText]}
      spinnerColor={stops ? colors.statusRed : colors.textSecondary}
    />
  )
}

/** Send, Next or Skip: a 36 pt pill that answers a 44 pt touch, since the page ignores hitSlop. */
export function MobileNativeChatPromptCardSend({
  label,
  pending,
  disabled,
  onPress,
  skips,
  alone
}: {
  label: string
  pending: boolean
  disabled: boolean
  onPress: () => void
  /** Skip moves on without an answer: an outline, not the filled pill. */
  skips: boolean
  /** Nothing sits before it in the bar. */
  alone: boolean
}): React.JSX.Element {
  const styles = useThemedStyles(mobileNativeChatAskStylesSheet)
  const colors = useMobileColors()
  return (
    <Pressable
      {...MOVES_ON}
      accessible={false}
      importantForAccessibility="no"
      disabled={disabled || pending}
      onPress={onPress}
      style={({ pressed }) => [styles.sendTarget, alone && styles.confirm, pressed && pressedStyle]}
    >
      <MobilePendingButton
        label={label}
        pending={pending}
        disabled={disabled}
        onPress={onPress}
        style={[styles.next, skips && styles.nextSkip]}
        labelStyle={[styles.nextText, skips && styles.nextSkipText]}
        spinnerColor={skips ? colors.textPrimary : colors.onAccent}
      />
    </Pressable>
  )
}

const ROW_HEIGHT = 32
const MIN_TOUCH_TARGET = 44

const headerStylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: ROW_HEIGHT,
    paddingHorizontal: LIST_ROW_PADDING
  },
  rowFlush: {
    paddingHorizontal: 0
  },
  face: {
    width: PROMPT_CARD_MARK_SLOT,
    height: PROMPT_CARD_MARK_SLOT,
    alignItems: 'center',
    justifyContent: 'center'
  },
  text: { ...type.rowSubtitle, flexShrink: 1, color: colors.textSecondary },
  count: { fontVariant: ['tabular-nums'] },
  // 44 tall to the touch inside the 32 pt line.
  queue: {
    marginLeft: 'auto',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: MIN_TOUCH_TARGET,
    marginVertical: (ROW_HEIGHT - MIN_TOUCH_TARGET) / 2
  }
}))
