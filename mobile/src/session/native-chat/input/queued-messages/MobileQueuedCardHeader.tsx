import type { ReactNode } from 'react'
import { ChevronDown, ChevronUp, Send } from 'lucide-react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useLargeSystemText } from '../../../../theme/use-large-system-text'
import { Button } from '../../../../ui/components/Button'
import { Text } from '../../../../ui/components/Text'
import { Icon } from '../../../../ui/icon'
import { cn, Pressable, View } from '../../../../ui/primitives'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { QUEUE_CLASS } from './mobile-native-chat-queued-message-styles'

/** Send all's state, which the header draws as a Paper compact button. */
export type MobileQueuedSendAll = {
  pending: boolean
  disabled: boolean
  onPress: () => void
  /** Why Send all waits, read under the header. */
  accessibilityHint?: string
}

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
  sendAll?: MobileQueuedSendAll
  onToggle: () => void
}): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const largeText = useLargeSystemText()
  const controls = sendAll ? (
    <>
      <Button
        label={t('chat.queuedMessages.sendAll', 'Send all')}
        variant="secondary"
        size="sm"
        icon={paused ? Send : undefined}
        loading={sendAll.pending}
        disabled={sendAll.disabled}
        accessibilityHint={sendAll.accessibilityHint}
        onPress={sendAll.onPress}
      />
      {actions}
    </>
  ) : (
    actions
  )
  const reason = sendAll?.accessibilityHint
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
      <View testID="queued-header" className={cn(QUEUE_CLASS.header, paused && 'bg-fill')}>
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
          className={cn(QUEUE_CLASS.headerFold, foldable && 'active:opacity-85')}
          onPress={onToggle}
        >
          <Text
            variant="caption"
            weight={paused ? 'medium' : 'semibold'}
            tone={paused ? 'foreground' : 'muted'}
            numberOfLines={1}
            className="shrink py-2"
          >
            {state}
          </Text>
          {count > 0 ? (
            <>
              <Text variant="caption" tone="muted" className="shrink-0 py-2 tabular-nums">
                ·
              </Text>
              <Text variant="caption" tone="muted" className="shrink-0 py-2 tabular-nums">
                {count}
              </Text>
            </>
          ) : null}
        </Pressable>
        {largeText ? null : controls}
        {foldable ? (
          // The label is the fold's one accessible control; this is its larger target.
          <Pressable
            testID="queued-fold-chevron"
            accessible={false}
            importantForAccessibility="no-hide-descendants"
            accessibilityElementsHidden
            aria-hidden
            className={cn(QUEUE_CLASS.foldChevron, 'active:opacity-85')}
            onPress={onToggle}
          >
            <Icon icon={open ? ChevronDown : ChevronUp} size={16} color={colors.mutedForeground} />
          </Pressable>
        ) : null}
      </View>
      {largeText && controls ? (
        <View className={cn(QUEUE_CLASS.headerActionsLine, paused && 'bg-fill')}>{controls}</View>
      ) : null}
      {reason && (
        <Text
          variant="caption"
          weight="semibold"
          tone="muted"
          className="shrink-0 px-3 py-2"
          accessibilityLiveRegion="polite"
        >
          {reason}
        </Text>
      )}
    </>
  )
}
