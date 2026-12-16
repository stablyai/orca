import type { ReactNode } from 'react'
import { useSyncExternalStore } from 'react'
import { Text, View, type LayoutRectangle } from 'react-native'
import {
  AlertCircle,
  Bot,
  CircleStop,
  Image as ImageIcon,
  MoreHorizontal,
  Play,
  Send,
  SquareTerminal
} from 'lucide-react-native'
import { isTuiAgent } from '../../../../../../src/shared/agent-launch/catalog/tui-agent-config'
import {
  queuedMessageCardSendNowAction,
  type QueuedMessageSendNowAction
} from '../../../../../../src/shared/agent-session/view/queued-message-send-now-action'
import { resolveBotItemOwnerName } from '../../../../../../src/shared/bots/bot-item-owner'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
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
import {
  QUEUE_ICON_SIZE,
  QUEUE_SEND_HIT_SLOP,
  queuedMessageStylesSheet
} from './mobile-native-chat-queued-message-styles'
import {
  agentMessagePrimarySender,
  agentMessageSenderIsSelfNamed
} from '../../../../../../src/shared/agent-session/view/messages/agent-message-presentation'
import type { AgentMessageSource } from '../../../../../../src/shared/agent-session/journal/agent-session-message-source'
import { MobileAgentIcon } from '../../../../components/icons/MobileAgentIcon'
import { useMobileAgentMessageView } from '../../transcript/agent-messages/mobile-agent-message-context'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import type { MobileQueuedCardControl } from './mobile-queued-card-actions'
import { useThemedStyles } from '../../../../theme/themed-styles'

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

/** A held card offers its retry while the agent works, unless that would cancel the turn or it's a run that goes next. */
export function mobileQueuedSendNowAction(
  card: MobileQueuedMessageCard,
  agentWorking: boolean,
  steerInterrupts: boolean
): QueuedMessageSendNowAction {
  const working =
    agentWorking &&
    (steerInterrupts || card.interruptsTurn || !card.needsAttention || card.automationRun)
  return queuedMessageCardSendNowAction(card, working === true, steerInterrupts)
}

export function MobileQueuedMessageCardRow({
  card,
  editor,
  onEditorLayout,
  ...actions
}: QueuedMessageCardRowProps): React.JSX.Element {
  const styles = useThemedStyles(queuedMessageStylesSheet)
  if (editor) {
    return (
      <View
        testID="queued-card-row"
        style={actions.divided && styles.divided}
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
  const styles = useThemedStyles(queuedMessageStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const returned = card.state === 'returned'
  const typist = usePhoneOtherPersonTypist(card.typist)
  const busy = busyControl !== undefined
  const sendNow = mobileQueuedSendNowAction(card, agentWorking, steerInterrupts)
  const interrupts = sendNow === 'interrupt'
  const resumes = sendNow === 'resume'
  const count = card.images?.length ?? 0
  const lit = useSyncExternalStore(
    headLight?.subscribe ?? subscribeNever,
    () => headLight?.get() === true
  )
  return (
    <View
      testID="queued-card-row"
      style={[styles.card, divided && styles.divided, lit && styles.lit]}
      onLayout={onRowHeight && ((event) => onRowHeight(event.nativeEvent.layout.height))}
    >
      <View style={[styles.row, dragHandle ? styles.rowWithHandle : null]}>
        {dragHandle}
        <View style={styles.textColumn}>
          <View style={styles.metaLine}>
            {card.needsAttention ? (
              <AlertCircle size={12} color={colors.statusRed} strokeWidth={2} />
            ) : null}
            {card.from ? <QueuedSenderMark from={card.from} /> : null}
            {card.from ? (
              <View style={styles.metaSenders}>
                <MobileAgentMessageSenders queued bare from={card.from} />
              </View>
            ) : card.itemOwner && resolveBotItemOwnerName(card.itemOwner) ? (
              <>
                <Text style={styles.metaText} numberOfLines={1}>
                  {t('bots.items.chat.forBot', 'For {{name}}', {
                    name: resolveBotItemOwnerName(card.itemOwner)
                  })}
                </Text>
                {typist ? (
                  <MobileQueuedTypedByLine typist={typist} textStyle={styles.metaText} />
                ) : null}
              </>
            ) : typist ? (
              <MobileQueuedTypedByLine typist={typist} textStyle={styles.metaText} />
            ) : card.automationRun ? (
              <Text style={styles.metaText} numberOfLines={1}>
                {t('session.queuedMessageCardRow.automation', 'Automation')}
              </Text>
            ) : (
              <Text style={styles.metaText} numberOfLines={1}>
                {t('session.queuedMessageCardRow.you', 'You')}
              </Text>
            )}
            {card.images ? (
              <View
                style={[styles.metaLine, styles.metaFixed]}
                accessible
                accessibilityLabel={
                  count === 1
                    ? t('session.queuedMessageCardRow.images_one', '{{count}} image', { count })
                    : t('session.queuedMessageCardRow.images_other', '{{count}} images', { count })
                }
              >
                <ImageIcon size={12} color={colors.textSecondary} strokeWidth={2} />
                <Text style={styles.metaText}>{count}</Text>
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
            card.switchesTo && card.hold !== 'paused' && isTuiAgent(card.switchesTo) ? (
              <View style={styles.metaLine}>
                <MobileAgentIcon agentId={card.switchesTo} size={12} />
                <Text style={styles.caption} numberOfLines={2}>
                  {card.caption}
                </Text>
              </View>
            ) : (
              <Text style={styles.caption} numberOfLines={2}>
                {card.caption}
              </Text>
            )
          ) : null}
        </View>
        <View style={styles.iconColumns}>
          {card.waitsForAgent ? null : (
            <MobilePendingButton
              label={
                interrupts
                  ? t('session.queuedMessageCardRow.interrupt', 'Interrupt & send')
                  : resumes
                    ? t('session.queuedMessageCardRow.resumeRun', 'Resume')
                    : t('session.queuedMessageCardRow.sendNow', 'Send now')
              }
              iconOnly
              accessibilityHint={
                interrupts
                  ? t(
                      'session.queuedMessageCardRow.interruptHint',
                      "Stop the agent's current turn and send this message now"
                    )
                  : resumes
                    ? t(
                        'session.queuedMessageCardRow.resumeRunHint',
                        'Runs in its place in the queue.'
                      )
                    : returned
                      ? t('session.queuedMessageCardRow.sendAgainHint', 'Send this message again')
                      : sendNow === 'steer'
                        ? t(
                            'session.queuedMessageCardRow.steerHint',
                            'Submit without interrupting the model'
                          )
                        : undefined
              }
              // A 32pt circle in its 44pt column; the slop stays inside the row, where Android takes it.
              hitSlop={QUEUE_SEND_HIT_SLOP}
              // Filled like the composer's primary while Steer queued would press it.
              style={[styles.sendButton, lit && styles.litAction]}
              icon={
                interrupts ? (
                  <CircleStop
                    size={QUEUE_ICON_SIZE}
                    color={lit ? colors.bgBase : colors.textPrimary}
                    strokeWidth={2}
                  />
                ) : resumes ? (
                  <Play
                    size={QUEUE_ICON_SIZE}
                    color={lit ? colors.bgBase : colors.textPrimary}
                    strokeWidth={2}
                  />
                ) : (
                  <Send
                    size={QUEUE_ICON_SIZE}
                    color={lit ? colors.bgBase : colors.textPrimary}
                    strokeWidth={2}
                  />
                )
              }
              spinnerColor={lit ? colors.bgBase : colors.textPrimary}
              pending={busyControl === 'send'}
              disabled={busy || steerHeld}
              onPress={onSend}
            />
          )}
          <MobilePendingButton
            label={t('session.queuedMessageCardRow.moreActions', 'More actions')}
            iconOnly
            icon={
              <MoreHorizontal size={QUEUE_ICON_SIZE} color={colors.textSecondary} strokeWidth={2} />
            }
            style={styles.moreButton}
            spinnerColor={colors.textSecondary}
            pending={busyControl === 'more'}
            disabled={busy}
            onPress={onMore}
          />
        </View>
      </View>
      {returned && card.caption ? (
        <View style={styles.expandedBody}>
          <Text style={[styles.caption, styles.captionReturned]}>{card.caption}</Text>
        </View>
      ) : null}
    </View>
  )
}

/** The sender's agent mark, as the transcript draws it, before the name. */
function QueuedSenderMark({ from }: { from: AgentMessageSource }): React.JSX.Element {
  const colors = useMobileColors()
  const sender = agentMessagePrimarySender(from)
  const { agentType } = useMobileAgentMessageView(sender)
  return agentType ? (
    <MobileAgentIcon agentId={agentType} size={12} />
  ) : agentMessageSenderIsSelfNamed(sender) ? (
    <SquareTerminal size={12} color={colors.textMuted} strokeWidth={2} />
  ) : (
    <Bot size={12} color={colors.textMuted} strokeWidth={2} />
  )
}
