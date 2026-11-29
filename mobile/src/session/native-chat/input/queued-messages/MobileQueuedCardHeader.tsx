import type { ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { ChevronDown, ChevronUp } from 'lucide-react-native'
import { agentMessagePrimarySender } from '../../../../../../src/shared/agent-session/view/messages/agent-message-presentation'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle } from '../../../../theme/mobile-theme'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { useLargeSystemText } from '../../../../theme/use-large-system-text'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileAgentMessageName } from '../../transcript/agent-messages/mobile-agent-message-context'
import {
  QUEUE_ICON_SIZE,
  queuedMessageStylesSheet
} from './mobile-native-chat-queued-message-styles'
import type { MobileQueuedMessageCard } from './mobile-structured-queued-message-cards'

/** "Queued · N" (or "Paused · N" with its actions) over the queue card, folding it to this one line,
 *  which then names the next message. Its chevron sits in the rows' ⋯ column. */
export function MobileQueuedCardHeader({
  cards,
  paused,
  open,
  foldable,
  attention,
  actions,
  onToggle
}: {
  cards: readonly MobileQueuedMessageCard[]
  paused: boolean
  open: boolean
  /** An inline editor, or an empty paused queue, keeps the card as it is. */
  foldable: boolean
  /** A message needs attention, which a folded card says aloud. */
  attention: boolean
  actions: ReactNode
  onToggle: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(queuedMessageStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const largeText = useLargeSystemText()
  const state = paused
    ? t('chat.queuedMessages.pausedState', 'Paused')
    : t('chat.queuedMessages.queuedState', 'Queued')
  const count =
    cards.length === 1
      ? t('chat.queuedMessages.queuedCount_one', '{{count}} queued message', { count: 1 })
      : t('chat.queuedMessages.queuedCount_other', '{{count}} queued messages', {
          count: cards.length
        })
  return (
    <>
      <View testID="queued-header" style={[styles.header, paused && styles.headerPaused]}>
        {/* A polite region, as the app's other notices: React Native has no status role. */}
        <Pressable
          testID="queued-fold-toggle"
          disabled={!foldable}
          accessibilityRole={foldable ? 'button' : undefined}
          accessibilityLabel={`${paused ? `${state}, ` : ''}${
            !open && attention
              ? t('chat.queuedMessages.foldNeedsAttention', '{{more}}, a message needs attention', {
                  more: count
                })
              : count
          }`}
          accessibilityState={foldable ? { expanded: open } : undefined}
          // react-native-web maps aria-expanded but not accessibilityState.expanded.
          aria-expanded={foldable ? open : undefined}
          accessibilityLiveRegion="polite"
          style={({ pressed }) => [styles.headerFold, pressed && foldable && pressedStyle]}
          onPress={onToggle}
        >
          <Text style={[styles.headerLabel, paused && styles.headerLabelPaused]}>{state}</Text>
          {cards.length > 0 ? (
            <>
              <Text style={styles.headerCount}>·</Text>
              <Text style={styles.headerCount}>{cards.length}</Text>
            </>
          ) : null}
          {!open && cards[0] ? <FoldedHead card={cards[0]} /> : null}
        </Pressable>
        {largeText ? null : actions}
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
      {/* Large text wraps the paused queue's actions onto their own line. */}
      {largeText && actions ? (
        <View style={[styles.headerActionsLine, styles.headerPaused]}>{actions}</View>
      ) : null}
    </>
  )
}

/** The folded card's one line: who sent the next message and how it starts. */
function FoldedHead({ card }: { card: MobileQueuedMessageCard }): React.JSX.Element {
  const styles = useThemedStyles(queuedMessageStylesSheet)
  const t = useMobileTranslation()
  const name = useMobileAgentMessageName(
    card.from ? agentMessagePrimarySender(card.from) : undefined
  )
  const sender = card.from
    ? (name ?? t('session.agentMessageAttribution.unnamedSender', 'an agent'))
    : card.typedByOther
      ? null
      : t('session.queuedMessageCardRow.you', 'You')
  return (
    <Text style={styles.foldedPreview} numberOfLines={1}>
      {'· '}
      {sender ? <Text style={styles.foldedSender}>{`${sender} `}</Text> : null}
      {card.line}
    </Text>
  )
}
