import type { ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ChevronDown, ChevronUp } from 'lucide-react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, spacing } from '../../../../theme/mobile-theme'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useLargeSystemText } from '../../../../theme/use-large-system-text'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import {
  QUEUE_ICON_SIZE,
  queuedMessageStylesSheet
} from './mobile-native-chat-queued-message-styles'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import {
  queueBatchBlockText,
  type AgentSessionQueueBatchBlock
} from '../../../../../../src/shared/agent-session/requests/agent-session-queued-message-wire'

export function MobileQueuedCardHeader({
  count,
  paused,
  open,
  foldable,
  attention,
  actions,
  sendAll,
  onToggle
}: {
  count: number
  paused: boolean
  open: boolean
  /** An inline editor, or an empty paused queue, keeps the card as it is. */
  foldable: boolean
  /** A message needs attention, which a folded card says aloud. */
  attention: boolean
  actions: ReactNode
  sendAll?: Pick<Parameters<typeof MobilePendingButton>[0], 'pending' | 'disabled' | 'onPress'> & {
    block: AgentSessionQueueBatchBlock | undefined
  }
  onToggle: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(queuedMessageStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const largeText = useLargeSystemText()
  const separateActions = largeText || (paused && sendAll !== undefined)
  const actionReason =
    sendAll?.block && !sendAll.pending ? queueBatchBlockText(sendAll.block, t) : undefined
  const controls = sendAll ? (
    <>
      <MobilePendingButton
        label={t('chat.queuedMessages.sendAll', 'Send all')}
        style={styles.headerAction}
        labelStyle={styles.actionLabel}
        spinnerColor={colors.textPrimary}
        pending={sendAll.pending}
        disabled={Boolean(actionReason) || sendAll.disabled}
        accessibilityHint={actionReason}
        onPress={sendAll.onPress}
      />
      {actions}
    </>
  ) : (
    actions
  )
  const state = paused
    ? t('chat.queuedMessages.pausedState', 'Paused')
    : t('chat.queuedMessages.queuedState', 'Queued')
  const countLabel =
    count === 1
      ? t('chat.queuedMessages.queuedCount_one', '{{count}} queued message', { count })
      : t('chat.queuedMessages.queuedCount_other', '{{count}} queued messages', { count })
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
          accessibilityLabel={summary}
          accessibilityState={foldable ? { expanded: open } : undefined}
          // react-native-web maps aria-expanded but not accessibilityState.expanded.
          aria-expanded={foldable ? open : undefined}
          accessibilityLiveRegion="polite"
          style={({ pressed }) => [styles.headerFold, pressed && foldable && pressedStyle]}
          onPress={onToggle}
        >
          <Text style={[styles.headerLabel, paused && styles.headerLabelPaused]}>{state}</Text>
          {count > 0 ? (
            <>
              <Text style={styles.headerCount}>·</Text>
              <Text style={styles.headerCount}>{count}</Text>
            </>
          ) : null}
        </Pressable>
        {separateActions ? null : controls}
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
            {open ? (
              <ChevronDown size={QUEUE_ICON_SIZE} color={colors.textMuted} strokeWidth={2} />
            ) : (
              <ChevronUp size={QUEUE_ICON_SIZE} color={colors.textMuted} strokeWidth={2} />
            )}
          </Pressable>
        ) : null}
      </View>
      {separateActions && controls ? (
        <View style={[styles.headerActionsLine, paused && styles.headerPaused]}>{controls}</View>
      ) : null}
      {actionReason ? (
        <Text
          style={[styles.headerLabel, { paddingHorizontal: spacing.md }]}
          accessibilityLiveRegion="polite"
        >
          {actionReason}
        </Text>
      ) : null}
    </>
  )
}
