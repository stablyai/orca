import type { ComponentProps, ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ChevronUp, Send } from 'lucide-react-native'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, spacing } from '../../../../theme/mobile-theme'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import { useNativeChatFontScale } from '../../preferences/native-chat-text-settings'
import { chatMetaType } from '../../transcript/messages/mobile-native-chat-message-styles'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useLargeSystemText } from '../../../../theme/use-large-system-text'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import {
  QUEUE_ICON_SIZE,
  queuedMessageStylesSheet
} from './mobile-native-chat-queued-message-styles'
import { DisclosureChevron } from '../../../../components/list/DisclosureChevron'

export const queuedCountLabel = (count: number, t: Translate) =>
  count === 1
    ? t('chat.queuedMessages.queuedCount_one', '{{count}} queued message', { count })
    : t('chat.queuedMessages.queuedCount_other', '{{count}} queued messages', { count })

export function MobileQueuedCardHeader({
  count,
  unsent,
  paused,
  notSent = false,
  open,
  foldable,
  attention,
  actions,
  sendAll,
  onToggle
}: {
  count: number
  unsent?: boolean
  paused: boolean
  /** No message here can be sent yet. */
  notSent?: boolean
  open: boolean
  /** An inline editor, or an empty paused queue, keeps the card as it is. */
  foldable: boolean
  /** A message needs attention, which a folded card says aloud. */
  attention: boolean
  actions: ReactNode
  sendAll?: Pick<
    ComponentProps<typeof MobilePendingButton>,
    'style' | 'pending' | 'disabled' | 'onPress' | 'accessibilityHint'
  >
  onToggle: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(queuedMessageStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const largeText = useLargeSystemText()
  const type = chatMetaType(useNativeChatFontScale())
  // Alone, Delete all fits beside the title at any text size.
  const ownLine = largeText && (paused || sendAll !== undefined)
  const controls = sendAll ? (
    <>
      <MobilePendingButton
        {...sendAll}
        label={t('chat.queuedMessages.sendAll', 'Send all')}
        icon={paused && <Send size={type.fontSize} color={colors.textPrimary} strokeWidth={2} />}
        labelStyle={[styles.actionLabel, type]}
        spinnerColor={colors.textPrimary}
      />
      {/* Paused actions have no side padding. This gap shrinks on a full row, so the chevron stays inside. */}
      {paused && !ownLine ? <View style={{ flexBasis: spacing.sm, flexShrink: 1 }} /> : null}
      {actions}
    </>
  ) : (
    actions
  )
  const stateStyle = [
    styles.headerLabel,
    type,
    paused && styles.headerLabelPaused,
    { flexShrink: 1 }
  ]
  const reason = sendAll?.accessibilityHint
  const state = unsent
    ? t('chat.offlineQueue.unsent', 'Unsent')
    : notSent
      ? t('chat.sharedHeld.notSent', 'Not sent')
      : paused
        ? t('chat.queuedMessages.pausedState', 'Paused')
        : t('chat.queuedMessages.queuedState', 'Queued')
  const countLabel = queuedCountLabel(count, t)
  const summary = `${paused ? `${state}, ` : ''}${
    !open && attention
      ? t('chat.queuedMessages.foldNeedsAttention', '{{more}}, a message needs attention', {
          more: countLabel
        })
      : countLabel
  }`
  return (
    <>
      <View testID="queued-header" style={[styles.header, paused && styles.headerPaused]}>
        {/* A polite region, as the app's other notices: React Native has no status role. */}
        <Pressable
          testID="queued-fold-toggle"
          disabled={!foldable}
          accessibilityRole={foldable ? 'button' : undefined}
          accessibilityLabel={unsent || notSent ? `${state}, ${count}` : summary}
          accessibilityState={foldable ? { expanded: open } : undefined}
          // react-native-web maps aria-expanded but not accessibilityState.expanded.
          aria-expanded={foldable ? open : undefined}
          accessibilityLiveRegion="polite"
          style={({ pressed }) => [
            styles.headerFold,
            // The gaps beside the actions take free room before the title grows.
            paused && !ownLine && sendAll && { flexBasis: 'auto', flexShrink: 100 },
            pressed && foldable && pressedStyle
          ]}
          onPress={onToggle}
        >
          <Text numberOfLines={1} style={stateStyle}>
            {state}
          </Text>
          {count > 0 ? (
            <>
              <Text style={[styles.headerCount, type]}>·</Text>
              <Text style={[styles.headerCount, type]}>{count}</Text>
            </>
          ) : null}
        </Pressable>
        {ownLine ? null : controls}
        {foldable ? (
          // The label is the fold's one accessible control; this is its larger target.
          <Pressable
            testID="queued-fold-chevron"
            accessible={false}
            importantForAccessibility="no-hide-descendants"
            accessibilityElementsHidden
            aria-hidden
            style={({ pressed }) => [styles.foldChevron, pressed && pressedStyle]}
            onPress={onToggle}
          >
            <DisclosureChevron expanded={open} collapsedDeg={0} expandedDeg={180}>
              <ChevronUp size={QUEUE_ICON_SIZE} color={colors.textMuted} strokeWidth={2} />
            </DisclosureChevron>
          </Pressable>
        ) : null}
      </View>
      {ownLine && controls ? (
        <View
          style={[
            styles.headerActionsLine,
            paused && styles.headerPaused,
            paused && sendAll && { columnGap: spacing.sm }
          ]}
        >
          {controls}
        </View>
      ) : null}
      {reason && (
        <Text style={[styles.headerNotice, type]} accessibilityLiveRegion="polite">
          {reason}
        </Text>
      )}
    </>
  )
}
