import type { ReactNode } from 'react'
import { useState, useSyncExternalStore } from 'react'
import { Text, View, type LayoutRectangle } from 'react-native'
import {
  AlertCircle,
  Bot,
  CircleStop,
  Image as ImageIcon,
  MoreHorizontal,
  Send,
  SquareTerminal
} from 'lucide-react-native'
import { isTuiAgent } from '../../../../../../src/shared/agent-launch/catalog/tui-agent-config'
import { queuedMessageCardSendNowAction } from '../../../../../../src/shared/agent-session/view/queued-message-send-now-action'
import { queuedMessageCardOffersSend } from '../../../../../../src/shared/agent-session/view/structured-agent-session-queued-cards'
import { resolveBotItemOwnerName } from '../../../../../../src/shared/bots/items/bot-item-owner'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import {
  taskReviewWords,
  type MobileQueuedMessageCard
} from './mobile-structured-queued-message-cards'
import type { MobileQueuedMessageInlineEditor } from './mobile-queued-message-edit-draft'
import type { ActionSheetAction } from '../../../../components/sheets/ActionSheetModal'
import { ConfirmModal } from '../../../../components/sheets/ConfirmModal'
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
  QUEUE_ICON_COLUMN,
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
import { mobileTuiAgentLabel } from '../../../../agents/mobile-tui-agents'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import { useMobileNativeChatOpenLiveSheet } from '../live-rail/mobile-native-chat-live-sheet-context'
import type { MobileQueuedCardActions, MobileQueuedCardControl } from './mobile-queued-card-actions'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { subscribeToNothing } from '../../../../../../src/shared/collections/subscribe-to-nothing'

/** Never a message id, so Edit and Delete stay available while the request is out. */
const COMMAND_STOP_KEY = '\u0000command-stop'

/** True for the first answer only, so a press on a closing sheet does nothing. */
function firstAnswer(): () => boolean {
  let open = true
  return () => {
    const first = open
    open = false
    return first
  }
}

/** The card's button and its ⋯ row, and the one sheet both open; only a confirmed request takes the lock. */
export function useQueuedCommandStopSheet(
  cards: readonly MobileQueuedMessageCard[] | undefined,
  { busyIds, run }: MobileQueuedCardActions,
  t: Translate
) {
  const [question, setQuestion] = useState<{
    consent: object
    agent: string
    open: boolean
    answer: () => boolean
  } | null>(null)
  const offer = question?.open ? cards?.find((card) => card.stopCommands)?.stopCommands : undefined
  // A changed or lost offer closes its question for good: a later offer is a new consent.
  const visible = question?.open === true && question.consent === offer?.consent
  if (question?.open && !visible) {
    setQuestion({ ...question, open: false })
  }
  const close = () => {
    question?.answer()
    setQuestion(question && { ...question, open: false })
  }
  const action = (card: MobileQueuedMessageCard | undefined): ActionSheetAction | undefined => {
    if (!card?.stopCommands || !card.switchesTo) {
      return undefined
    }
    const { consent } = card.stopCommands
    const agent = mobileTuiAgentLabel(card.switchesTo)
    return {
      id: 'stopCommands',
      label: t(
        'chat.queuedMessages.stopCommands',
        'Stop all commands to switch harness to {{agent}}',
        { agent }
      ),
      icon: CircleStop,
      disabled: busyIds.has(COMMAND_STOP_KEY),
      closeBeforePress: true,
      onPress: () => setQuestion({ consent, agent, open: true, answer: firstAnswer() })
    }
  }
  // Kept after closing, so the sheet can slide away.
  const sheet = question ? (
    <ConfirmModal
      visible={visible}
      title={t(
        'chat.queuedMessages.stopCommandsTitle',
        'Stop all {{from}} background commands so this chat can switch harness to {{agent}}?',
        { from: mobileTuiAgentLabel('codex'), agent: question.agent }
      )}
      message={t(
        'chat.queuedMessages.stopCommandsWarning',
        "This includes every command running when Codex handles the request, even ones started after you confirm. Dev servers may stop and won't restart on their own. Your message stays queued."
      )}
      confirmLabel={t('chat.queuedMessages.stopCommandsConfirm', 'Stop all commands')}
      onConfirm={() => {
        if (visible && offer && question.answer()) {
          run(COMMAND_STOP_KEY, offer.request)
        }
      }}
      onCancel={close}
    />
  ) : null
  return { action, sheet }
}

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
  /** Set on the switch that only this chat's background commands hold. */
  stopCommands?: ActionSheetAction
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

function useTaskReview(card: MobileQueuedMessageCard, t: Translate, hidden: boolean) {
  const { taskReview, switchesTo } = card
  const open = useMobileNativeChatOpenLiveSheet(taskReview?.ids)
  if (hidden || !taskReview || !switchesTo || !open) {
    return null
  }
  const words = taskReviewWords(taskReview, switchesTo, t)
  const showIcon = !words.caption && isTuiAgent(switchesTo)
  const icon = showIcon ? <MobileAgentIcon agentId={switchesTo} size={14} /> : undefined
  return { ...words, open, icon }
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
  stopCommands,
  onRowHeight,
  dragHandle
}: Omit<QueuedMessageCardRowProps, 'editor' | 'onEditorLayout'>): React.JSX.Element {
  const styles = useThemedStyles(queuedMessageStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const returned = card.state === 'returned'
  const review = useTaskReview(card, t, returned || !!stopCommands)
  const caption = review ? review.caption : card.caption
  const typist = usePhoneOtherPersonTypist(card.typist)
  // A card that needs attention offers its retry unless sending now would cancel the running turn.
  const busy = busyControl !== undefined
  const sendNow = queuedMessageCardSendNowAction(
    card,
    agentWorking && (steerInterrupts || card.interruptsTurn || !card.needsAttention),
    steerInterrupts
  )
  const interrupts = sendNow === 'interrupt'
  const count = card.images?.length ?? 0
  const lit = useSyncExternalStore(
    headLight?.subscribe ?? subscribeToNothing,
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
            ) : card.sender ? (
              <Text style={styles.metaText} numberOfLines={1}>
                {card.sender}
              </Text>
            ) : card.orca ? null : (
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
          {caption && !returned ? (
            card.switchesTo && card.hold !== 'paused' && isTuiAgent(card.switchesTo) ? (
              <View style={styles.metaLine}>
                <MobileAgentIcon agentId={card.switchesTo} size={12} />
                <Text
                  style={styles.caption}
                  numberOfLines={card.waitsForBackgroundTasks ? undefined : 2}
                >
                  {caption}
                </Text>
              </View>
            ) : (
              <Text style={styles.caption} numberOfLines={2}>
                {caption}
              </Text>
            )
          ) : null}
          {review ? (
            <MobilePendingButton
              label={review.label}
              numberOfLines={0}
              icon={review.icon}
              style={[
                styles.steerPill,
                { minHeight: QUEUE_ICON_COLUMN, maxWidth: '100%', alignSelf: 'flex-start' }
              ]}
              labelStyle={[styles.steerLabel, { flexShrink: 1 }]}
              spinnerColor={colors.textPrimary}
              onPress={review.open}
            />
          ) : null}
        </View>
        <View style={styles.iconColumns}>
          {!queuedMessageCardOffersSend(card, agentWorking) ? null : (
            <MobilePendingButton
              label={
                interrupts
                  ? t('session.queuedMessageCardRow.interrupt', 'Interrupt & send')
                  : t('session.queuedMessageCardRow.sendNow', 'Send now')
              }
              iconOnly
              accessibilityHint={
                interrupts
                  ? t(
                      'session.queuedMessageCardRow.interruptHint',
                      "Stop the agent's current turn and send this message now"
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
      {stopCommands ? (
        <MobilePendingButton
          label={stopCommands.label}
          numberOfLines={0}
          style={[styles.headerAction, styles.card]}
          labelStyle={styles.actionLabel}
          spinnerColor={colors.textPrimary}
          disabled={stopCommands.disabled}
          onPress={stopCommands.onPress}
        />
      ) : null}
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
