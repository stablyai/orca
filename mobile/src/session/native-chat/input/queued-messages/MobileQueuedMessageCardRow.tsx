import type { ReactNode } from 'react'
import { useSyncExternalStore } from 'react'
import type { LayoutRectangle } from 'react-native'
import {
  AlertCircle,
  Bot,
  CircleStop,
  Image as ImageIcon,
  MoreHorizontal,
  Send,
  SquareTerminal
} from 'lucide-react-native'
import { queuedMessageCardSendNowAction } from '../../../../../../src/shared/agent-session/view/queued-message-send-now-action'
import { resolveBotItemOwnerName } from '../../../../../../src/shared/bots/bot-item-owner'
import { IconButton } from '../../../../ui/components/IconButton'
import { Text } from '../../../../ui/components/Text'
import { Icon, type UiIcon } from '../../../../ui/icon'
import { cn, MotionSurface, Pressable, View } from '../../../../ui/primitives'
import { pressFillStyle, pressScaleStyle } from '../../../../ui/press'
import { useReduceMotion } from '../../../../platform/accessibility/use-reduced-motion'
import { textStyles } from '../../../../ui/theme/tokens'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { MobileNativeChatPendingDisc } from '../MobileNativeChatPendingDisc'
import type { MobileQueuedMessageCard } from './mobile-structured-queued-message-cards'
import type { MobileQueuedMessageInlineEditor } from './mobile-queued-message-edit-draft'
import { MobileQueuedMessageComposer } from './MobileQueuedMessageComposer'
import { MobileQueuedCardText } from './MobileQueuedCardText'
import type { MobileQueuedHeadLight } from './mobile-queued-head-light'
import { MobileAgentMessageSenders } from '../../transcript/agent-messages/MobileAgentMessageSenders'
import {
  MobileQueuedTypedByLine,
  usePhoneOtherPersonTypist
} from '../../transcript/messages/MobileNativeChatUserMessageMarks'
import { QUEUE_CLASS } from './mobile-native-chat-queued-message-styles'
import {
  agentMessagePrimarySender,
  agentMessageSenderIsSelfNamed
} from '../../../../../../src/shared/agent-session/view/messages/agent-message-presentation'
import type { AgentMessageSource } from '../../../../../../src/shared/agent-session/journal/agent-session-message-source'
import { MobileAgentIcon } from '../../../../components/icons/MobileAgentIcon'
import { useMobileAgentMessageView } from '../../transcript/agent-messages/mobile-agent-message-context'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { MobileQueuedCardControl } from './mobile-queued-card-actions'

const subscribeNever = () => () => undefined

type QueuedMessageCardRowProps = {
  dragHandle?: ReactNode
  card: MobileQueuedMessageCard
  editor?: MobileQueuedMessageInlineEditor
  /** The control whose action for this card is on its way, if any. */
  busyControl?: MobileQueuedCardControl
  /** Set on the card the composer's Steer queued preview would send. */
  headLight?: MobileQueuedHeadLight
  steerHeld: boolean
  /** Steer only into a running turn; an idle agent's card reads Send. */
  agentWorking: boolean
  /** Sending into the running turn cancels it first: the send control warns before interrupting. */
  steerInterrupts?: boolean
  /** Draws the hairline above the row: under the header, every row. */
  divided: boolean
  /** The whole message is open; held by the list so folding, which remounts rows, keeps it. */
  expanded: boolean
  onToggleExpanded: () => void
  onSend: () => void
  onMore: () => void
  onEditorLayout: (row: LayoutRectangle) => void
  /** The compact row's height, so the list can scroll to a row that needs attention. */
  onRowHeight?: (height: number) => void
}

export function MobileQueuedMessageCardRow({
  card,
  editor,
  onEditorLayout,
  ...actions
}: QueuedMessageCardRowProps): React.JSX.Element {
  if (editor) {
    return (
      <View
        testID="queued-card-row"
        className={actions.divided ? QUEUE_CLASS.divided : undefined}
        onLayout={(event) => {
          onEditorLayout(event.nativeEvent.layout)
          // An open editor still stacks above later rows, so the list places them past it.
          actions.onRowHeight?.(event.nativeEvent.layout.height)
        }}
      >
        <MobileQueuedMessageComposer editor={editor} from={card.from} itemOwner={card.itemOwner} />
      </View>
    )
  }
  return <QueuedMessageCardContents card={card} {...actions} />
}

function QueuedMessageCardContents({
  card,
  busyControl,
  headLight,
  steerHeld,
  agentWorking,
  steerInterrupts = false,
  divided,
  expanded,
  onToggleExpanded,
  onSend,
  onMore,
  onRowHeight,
  dragHandle
}: Omit<QueuedMessageCardRowProps, 'editor' | 'onEditorLayout'>): React.JSX.Element {
  const colors = useUiColors()
  const t = useMobileTranslation()
  // The typed-by line belongs to the transcript and takes a style: Paper's caption in muted.
  const metaText = { ...textStyles.caption, color: colors.mutedForeground }
  const returned = card.state === 'returned'
  const typist = usePhoneOtherPersonTypist(card.typist)
  // A card that needs attention offers its retry unless sending now would cancel the running turn.
  const busy = busyControl !== undefined
  const sendNow = queuedMessageCardSendNowAction(
    card,
    agentWorking && (steerInterrupts || !card.needsAttention),
    steerInterrupts
  )
  const interrupts = sendNow === 'interrupt'
  const count = card.images?.length ?? 0
  const sendLabel = interrupts
    ? t('session.queuedMessageCardRow.interrupt', 'Interrupt & send')
    : t('session.queuedMessageCardRow.sendNow', 'Send now')
  const sendHint = interrupts
    ? t(
        'session.queuedMessageCardRow.interruptHint',
        "Stop the agent's current turn and send this message now"
      )
    : returned
      ? t('session.queuedMessageCardRow.sendAgainHint', 'Send this message again')
      : sendNow === 'steer'
        ? t('session.queuedMessageCardRow.steerHint', 'Submit without interrupting the model')
        : undefined
  const lit = useSyncExternalStore(
    headLight?.subscribe ?? subscribeNever,
    () => headLight?.get() === true
  )
  return (
    <View
      testID="queued-card-row"
      // The head card the composer's Steer queued would send.
      className={cn(QUEUE_CLASS.card, divided && QUEUE_CLASS.divided, lit && 'bg-fill')}
      onLayout={onRowHeight && ((event) => onRowHeight(event.nativeEvent.layout.height))}
    >
      <View className={dragHandle ? QUEUE_CLASS.rowWithHandle : QUEUE_CLASS.row}>
        {dragHandle}
        <View className={QUEUE_CLASS.textColumn}>
          <View className={QUEUE_CLASS.metaLine}>
            {card.needsAttention ? (
              <Icon icon={AlertCircle} size={16} color={colors.dangerText} />
            ) : null}
            {card.from ? <QueuedSenderMark from={card.from} /> : null}
            {card.from ? (
              <View className="min-w-0 shrink">
                <MobileAgentMessageSenders queued bare from={card.from} />
              </View>
            ) : card.itemOwner && resolveBotItemOwnerName(card.itemOwner) ? (
              <>
                <Text variant="caption" tone="muted" numberOfLines={1} className="shrink">
                  {t('bots.items.chat.forBot', 'For {{name}}', {
                    name: resolveBotItemOwnerName(card.itemOwner)
                  })}
                </Text>
                {typist ? <MobileQueuedTypedByLine typist={typist} textStyle={metaText} /> : null}
              </>
            ) : typist ? (
              <MobileQueuedTypedByLine typist={typist} textStyle={metaText} />
            ) : (
              <Text variant="caption" tone="muted" numberOfLines={1} className="shrink">
                {t('session.queuedMessageCardRow.you', 'You')}
              </Text>
            )}
            {card.images ? (
              <View
                className={cn(QUEUE_CLASS.metaLine, 'shrink-0')}
                accessible
                accessibilityLabel={
                  count === 1
                    ? t('session.queuedMessageCardRow.images_one', '{{count}} image', { count })
                    : t('session.queuedMessageCardRow.images_other', '{{count}} images', { count })
                }
              >
                <Icon icon={ImageIcon} size={16} color={colors.mutedForeground} />
                <Text variant="caption" tone="muted" className="shrink">
                  {count}
                </Text>
              </View>
            ) : null}
          </View>
          <MobileQueuedCardText
            text={card.line}
            lines={1}
            expanded={expanded}
            onToggle={onToggleExpanded}
          />
          {card.caption && !returned ? (
            <Text variant="caption" tone="muted" numberOfLines={2}>
              {card.caption}
            </Text>
          ) : null}
        </View>
        <View className="shrink-0 flex-row items-center">
          {card.waitsForAgent ? null : busyControl === 'send' ? (
            <MobileNativeChatPendingDisc label={sendLabel} variant={lit ? 'filled' : 'plain'} />
          ) : (
            <QueuedSendButton
              icon={interrupts ? CircleStop : Send}
              // A lit card's send fills like the composer's primary (orca #40820).
              filled={lit}
              label={sendLabel}
              hint={sendHint}
              disabled={busy || steerHeld}
              onPress={onSend}
            />
          )}
          {busyControl === 'more' ? (
            <MobileNativeChatPendingDisc
              label={t('session.queuedMessageCardRow.moreActions', 'More actions')}
              variant="plain"
            />
          ) : (
            <IconButton
              icon={MoreHorizontal}
              accessibilityLabel={t('session.queuedMessageCardRow.moreActions', 'More actions')}
              disabled={busy}
              onPress={onMore}
            />
          )}
        </View>
      </View>
      {returned && card.caption ? (
        <View className={QUEUE_CLASS.expandedBody}>
          <Text variant="caption" tone="danger">
            {card.caption}
          </Text>
        </View>
      ) : null}
    </View>
  )
}

/** The sender's agent mark, as the transcript draws it, before the name. */
function QueuedSenderMark({ from }: { from: AgentMessageSource }): React.JSX.Element {
  const colors = useUiColors()
  const sender = agentMessagePrimarySender(from)
  const { agentType } = useMobileAgentMessageView(sender)
  return agentType ? (
    <MobileAgentIcon agentId={agentType} size={16} />
  ) : (
    <Icon
      icon={agentMessageSenderIsSelfNamed(sender) ? SquareTerminal : Bot}
      size={16}
      color={colors.mutedForeground}
    />
  )
}

/** IconButton's plain or filled look, drawn here for the hint IconButton doesn't take. */
function QueuedSendButton({
  icon,
  filled,
  label,
  hint,
  disabled,
  onPress
}: {
  icon: UiIcon
  filled: boolean
  label: string
  hint: string | undefined
  disabled: boolean
  onPress: () => void
}): React.JSX.Element {
  const colors = useUiColors()
  const reduceMotion = useReduceMotion()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
    >
      {({ pressed }) => (
        <MotionSurface
          className={cn('size-11 items-center justify-center rounded-full', filled && 'bg-primary')}
          style={
            filled
              ? pressScaleStyle(pressed, reduceMotion)
              : pressFillStyle(pressed, colors.fillPressed)
          }
        >
          <Icon
            icon={icon}
            size={24}
            color={
              disabled
                ? colors.faintForeground
                : filled
                  ? colors.primaryForeground
                  : colors.foreground
            }
          />
        </MotionSurface>
      )}
    </Pressable>
  )
}
