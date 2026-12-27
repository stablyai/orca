import { MobileNativeChatQueueFrame } from './MobileNativeChatQueueFrame'
import { DragReorderList } from '../../../../components/reorder/DragReorderList'
import type { DragReorderMove } from '../../../../components/reorder/drag-reorder-positions'
import { useContext, useLayoutEffect, useState, type ReactNode } from 'react'
import type { LayoutRectangle } from 'react-native'
import { ArrowUpRight, CircleStop, Pencil, Play, Send, Trash2 } from 'lucide-react-native'
import {
  ActionSheetModal,
  type ActionSheetAction
} from '../../../../components/sheets/ActionSheetModal'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing } from '../../../../theme/mobile-theme'
import type { MobileQueuedMessageCard } from './mobile-structured-queued-message-cards'
import type { MobileQueuedHeadLight } from './mobile-queued-head-light'
import {
  createMobileQueuedCardActionStore,
  useMobileQueuedCardActions,
  type MobileQueuedCardActions
} from './mobile-queued-card-actions'
import { headSendableQueuedMessageCard } from '../../../../../../src/shared/agent-session/view/structured-agent-session-queued-cards'
import { queuedMessageCardSendNowAction } from '../../../../../../src/shared/agent-session/view/queued-message-send-now-action'
import {
  queueBatchBlockText,
  type AgentSessionQueuePause
} from '../../../../../../src/shared/agent-session/requests/agent-session-queued-message-wire'
import type { QueueBatchControl } from '../../../../../../src/shared/agent-session/view/structured-agent-session-queue-batch'
import type { MobileQueuedMessageEdit } from './use-mobile-structured-queued-message-controls'
import type { MobileQueuedMessageInlineEditor } from './mobile-queued-message-edit-draft'
import { MobileQueuedMessageCardRow, useQueuedCommandStopSheet } from './MobileQueuedMessageCardRow'
import { MobileQueuedCardHeader, queuedCountLabel } from './MobileQueuedCardHeader'
import { MobileQueuedMessageScrollList } from './MobileQueuedMessageScrollList'
import { useQueuedRowShow } from './mobile-queued-row-frame'
import { queuedMessageStylesSheet } from './mobile-native-chat-queued-message-styles'
import {
  agentMessagePrimarySender,
  agentMessageSenderCanOpen
} from '../../../../../../src/shared/agent-session/view/messages/agent-message-presentation'
import {
  MobileAgentMessageOpenContext,
  useMobileAgentMessageName
} from '../../transcript/agent-messages/mobile-agent-message-context'
import {
  MobileNativeChatQueueAbovePromptContext,
  useMobileNativeChatLowerRegion
} from '../../lower-region/mobile-native-chat-lower-region-context'
import { useNativeChatFontScale } from '../../preferences/native-chat-text-settings'
import { chatMetaType } from '../../transcript/messages/mobile-native-chat-message-styles'
import { useThemedStyles } from '../../../../theme/themed-styles'

// Use NUL-prefixed header keys because message ids cannot contain NUL.
// Resume and Clear all share one key: a Resume would send the cards a Clear is deleting.
const QUEUE_KEY = '\u0000queue'
const MOVE_KEY = '\u0000move'

type ChordHeadInput = Pick<
  MobileNativeChatQueuedMessagesProps,
  'steerHeld' | 'agentWorking' | 'steerInterrupts' | 'editor'
> & { cards?: readonly MobileQueuedMessageCard[] }

/** The card an empty Cmd/Ctrl+Enter presses, or null where it presses none. */
export function mobileNativeChatChordHeadId(
  input: ChordHeadInput,
  offersChoice: boolean
): string | null {
  const { cards, steerHeld, agentWorking = false, steerInterrupts = false, editor } = input
  // Mid-turn in either follow-up mode where the chord offers a choice, or with no turn running (a paused queue after Stop).
  const steers = !steerHeld && (offersChoice || !agentWorking)
  const head =
    cards && steers ? headSendableQueuedMessageCard(cards, agentWorking, steerInterrupts) : null
  return head && editor?.messageId !== head.messageId ? head.messageId : null
}

export type MobileNativeChatQueuedMessagesProps = {
  /** The chat's card actions, owned above the list; a list mounted alone keeps its own. */
  actions?: MobileQueuedCardActions
  cards?: MobileQueuedMessageCard[]
  unsentCopy?: (text: string) => ActionSheetAction
  onSend?: (messageId: string) => Promise<boolean>
  sendAll?: QueueBatchControl
  onDelete?: (messageId: string) => Promise<boolean>
  onClearAll?: (messageIds: string[]) => Promise<boolean>
  /** What Delete all deletes and holds, never another agent's mail; the cards when omitted. */
  clearIds?: readonly string[]
  /** Offers Clear all while the queue still sends on its own; otherwise only a paused queue does. */
  clearable?: boolean
  // Older hosts cannot edit inline; copy their draft to the composer.
  onEdit?: MobileQueuedMessageEdit
  editor?: MobileQueuedMessageInlineEditor
  onMove?: (move: DragReorderMove) => Promise<boolean>
  pause?: AgentSessionQueuePause | null
  onResume?: () => Promise<boolean>
  /** The host would likely refuse a send now; an estimate, so Send now stays in each menu. */
  limitHolds?: boolean
  steerHeld?: boolean
  /** Lights the head card while the composer previews sending it (Steer queued). */
  headLight?: MobileQueuedHeadLight
  /** The agent is working: a steerable card's Send steers into the turn. */
  agentWorking?: boolean
  /** Sending into the running turn cancels it first: Send warns before interrupting. */
  steerInterrupts?: boolean
}

export function MobileNativeChatQueuedMessages({
  actions,
  cards,
  unsentCopy,
  onSend,
  sendAll,
  onDelete,
  onClearAll,
  clearIds: heldIds,
  clearable = false,
  onEdit,
  editor,
  onMove,
  pause,
  onResume,
  limitHolds = false,
  steerHeld = false,
  headLight,
  agentWorking = false,
  steerInterrupts = false
}: MobileNativeChatQueuedMessagesProps): React.JSX.Element | null {
  const styles = useThemedStyles(queuedMessageStylesSheet)
  const type = chatMetaType(useNativeChatFontScale())
  const colors = useMobileColors()
  const lowerRegion = useMobileNativeChatLowerRegion()
  useLayoutEffect(() => lowerRegion?.layoutChanged())
  const t = useMobileTranslation()
  const [ownStore] = useState(createMobileQueuedCardActionStore)
  const ownActions = useMobileQueuedCardActions(ownStore, '')
  const { busyIds, run } = actions ?? ownActions
  const commandStop = useQueuedCommandStopSheet(cards, { busyIds, run }, t)
  const [menuFor, setMenuFor] = useState<string | null>(null)
  // The messages Delete all asked about, kept after closing so the sheet can slide away.
  const [clearAsk, setClearAsk] = useState<{ ids: string[]; open: boolean } | null>(null)
  // Folded by default above a prompt card, open above the composer; a choice holds until that changes.
  const abovePrompt = useContext(MobileNativeChatQueueAbovePromptContext)
  const [openChoice, setOpenChoice] = useState<{ open: boolean; abovePrompt: boolean } | null>(null)
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set())
  const liveIds = cards?.map((card) => card.messageId) ?? []
  const attentionIds =
    cards?.filter((card) => card.needsAttention).map((card) => card.messageId) ?? []
  const liveKey = `${liveIds.join('\u0000')}\u0001${attentionIds.join('\u0000')}`
  const [seen, setSeen] = useState({ key: liveKey, ids: liveIds, attentionIds })
  // The card a failure opened the list for, scrolled into view once its row lays out.
  const [showRowId, setShowRowId] = useState(
    () => cards?.find((card) => card.needsAttention)?.messageId ?? null
  )
  const measureRow = useQueuedRowShow(showRowId, setShowRowId, liveIds)
  // Open in the ⋯ menu goes to the sender's chat, as the name does in the row.
  const openSender = useContext(MobileAgentMessageOpenContext)
  const menuFrom = cards?.find((card) => card.messageId === menuFor)?.from
  const menuSender = menuFrom ? agentMessagePrimarySender(menuFrom) : undefined
  const menuSenderName = useMobileAgentMessageName(menuSender)
  // A choice made in one placement never comes back in a later one (a new prompt folds again);
  // checked first, so a choice this render makes below wins.
  if (openChoice !== null && openChoice.abovePrompt !== abovePrompt) {
    setOpenChoice(null)
  }
  if (liveKey !== seen.key) {
    setSeen({ key: liveKey, ids: liveIds, attentionIds })
    const newest = cards?.at(-1)
    // A message the person just queued opens the list, so it never lands folded out of sight;
    // a delete or reorder that leaves an older card last does not, nor a whole new queue (a switch).
    if (
      newest &&
      !newest.from &&
      !seen.ids.includes(newest.messageId) &&
      seen.ids.some((messageId) => liveIds.includes(messageId))
    ) {
      setOpenChoice({ open: true, abovePrompt })
      setShowRowId(newest.messageId)
    }
    // A card that newly needs attention (failed or returned) opens a folded list, so its own
    // Send is in reach.
    const newlyFailed = attentionIds.find((messageId) => !seen.attentionIds.includes(messageId))
    if (newlyFailed !== undefined) {
      setOpenChoice({ open: true, abovePrompt })
      setShowRowId(newlyFailed)
    }
    // Forget expanded ids of cards that left the queue.
    if ([...expandedIds].some((messageId) => !liveIds.includes(messageId))) {
      setExpandedIds(new Set([...expandedIds].filter((messageId) => liveIds.includes(messageId))))
    }
  }
  // A paused queue with no card left (its last one on its way) still offers Resume.
  if (!cards || (cards.length === 0 && !pause)) {
    if (openChoice !== null) {
      setOpenChoice(null)
    }
    if (clearAsk !== null) {
      setClearAsk(null)
    }
    return null
  }
  const toggleExpanded = (messageId: string) =>
    setExpandedIds((current) => {
      const next = new Set(current)
      if (!next.delete(messageId)) {
        next.add(messageId)
      }
      return next
    })
  // Folded to its header by default above a prompt card, unless a message needs attention.
  const attention = cards.some((card) => card.needsAttention)
  const open = openChoice?.abovePrompt === abovePrompt ? openChoice.open : !abovePrompt || attention
  // An inline editor keeps the list open so the edit stays in view; the header cannot fold it.
  const showAll = open || editor !== undefined
  const foldable = cards.length > 0 && editor === undefined
  const queueBusy = busyIds.has(QUEUE_KEY)
  const sendingAll = busyIds.get(QUEUE_KEY) === 'sendAll'
  const actionReason =
    sendAll?.block && !sendingAll ? queueBatchBlockText(sendAll.block, t) : undefined
  // The card the steer shortcut presses.
  const headId = headSendableQueuedMessageCard(cards, agentWorking, steerInterrupts)?.messageId
  const messageIds = cards.map((card) => card.messageId)
  const clearIds = heldIds ? [...heldIds] : messageIds
  // Clear all takes every held message, so it waits for any one's own action rather than skip it.
  const clearBusy = queueBusy || clearIds.some((messageId) => busyIds.has(messageId))
  const clearAll = () => {
    if (onClearAll) {
      void run(QUEUE_KEY, () => onClearAll(clearIds), clearIds, 'deleteAll')
    }
  }
  // Forget closed menu identity so a Stop-requeued draft with the same id cannot reopen it.
  const menuCard = cards.find((card) => card.messageId === menuFor)
  if (menuFor !== null && !menuCard) {
    setMenuFor(null)
  }
  const pausedActionStyle = [styles.headerAction, { gap: spacing.xxs, paddingHorizontal: 0 }]
  // At a limit the host marks the queue instead of pausing it; only its own list may be deleted.
  const offersDeleteAll = pause ? clearIds.length > 0 : cards[0]?.limitHeld && heldIds?.length
  // A changed list closes the question, so a confirm never deletes a message it did not count.
  const askingClear = Boolean(
    clearAsk?.open && offersDeleteAll && clearAsk.ids.join('\u0000') === clearIds.join('\u0000')
  )
  if (clearAsk?.open && !askingClear) {
    setClearAsk({ ...clearAsk, open: false })
  }
  const deleteAll =
    onClearAll && offersDeleteAll ? (
      <MobilePendingButton
        label={t('chat.queuedMessages.deleteAll', 'Delete all')}
        icon={<Trash2 size={type.fontSize} color={colors.textPrimary} strokeWidth={2} />}
        iconOnly
        style={[styles.headerAction, styles.card]}
        spinnerColor={colors.textPrimary}
        pending={busyIds.get(QUEUE_KEY) === 'deleteAll'}
        disabled={clearBusy}
        onPress={() => setClearAsk({ ids: clearIds, open: true })}
      />
    ) : null
  // A paused queue keeps a header for Resume and Clear all; an offline one offers Clear all in each menu.
  const headerActions = pause ? (
    <>
      <MobilePendingButton
        label={t('chat.queuedMessages.resume', 'Resume')}
        accessibilityLabel={t(
          'chat.queuedMessages.resumeSending',
          'Resume sending the queued messages'
        )}
        icon={<Play size={type.fontSize} color={colors.textPrimary} strokeWidth={2} />}
        style={pausedActionStyle}
        labelStyle={[styles.actionLabel, type, { fontWeight: '600' }]}
        spinnerColor={colors.textPrimary}
        pending={busyIds.get(QUEUE_KEY) === 'resume'}
        disabled={queueBusy}
        onPress={() => void run(QUEUE_KEY, onResume && (() => onResume()), undefined, 'resume')}
      />
      {deleteAll}
    </>
  ) : (
    deleteAll
  )
  const toggleFold = () => {
    setShowRowId(null)
    setOpenChoice({ open: !showAll, abovePrompt })
  }
  const renderRow = (
    card: MobileQueuedMessageCard,
    reveal: (row: LayoutRectangle) => void,
    show: (row: LayoutRectangle) => void,
    handle?: ReactNode
  ) => {
    return (
      <MobileQueuedMessageCardRow
        key={card.messageId}
        card={card}
        dragHandle={handle}
        editor={editor?.messageId === card.messageId ? editor : undefined}
        busyControl={busyIds.get(card.messageId)}
        headLight={card.messageId === headId ? headLight : undefined}
        steerHeld={steerHeld}
        sendInMenuOnly={
          limitHolds &&
          card.limitHeld === true &&
          !card.needsAttention &&
          (card.command === true || !card.targetsOtherAgent)
        }
        agentWorking={agentWorking}
        steerInterrupts={steerInterrupts}
        divided
        expanded={expandedIds.has(card.messageId)}
        onToggleExpanded={() => toggleExpanded(card.messageId)}
        onSend={() => void run(card.messageId, onSend)}
        onMore={() => setMenuFor(card.messageId)}
        stopCommands={commandStop.action(card)}
        onEditorLayout={reveal}
        onRowHeight={(height) => measureRow({ messageIds, showAll }, card.messageId, height, show)}
      />
    )
  }
  const menuEditable = menuCard && onEdit && !editor && !busyIds.has(menuCard.messageId)
  const menuInterrupts =
    menuCard !== undefined &&
    queuedMessageCardSendNowAction(
      menuCard,
      agentWorking && (steerInterrupts || menuCard.interruptsTurn || !menuCard.needsAttention),
      steerInterrupts
    ) === 'interrupt'
  return (
    <MobileNativeChatQueueFrame editing={editor !== undefined}>
      <MobileNativeChatQueueFrame box editing={editor !== undefined}>
        <MobileQueuedCardHeader
          count={cards.length}
          unsent={!!unsentCopy}
          paused={pause != null}
          open={showAll}
          foldable={foldable}
          attention={attention}
          actions={headerActions}
          sendAll={
            sendAll && {
              style: pause ? pausedActionStyle : styles.headerAction,
              accessibilityHint: actionReason,
              pending: sendingAll,
              disabled: Boolean(actionReason) || busyIds.size > 0,
              onPress: () => void run(QUEUE_KEY, sendAll.send, [MOVE_KEY, ...messageIds], 'sendAll')
            }
          }
          onToggle={toggleFold}
        />
        {showAll && cards.length > 0 ? (
          <MobileQueuedMessageScrollList
            messageIds={messageIds}
            newestIsPersons={!cards.at(-1)?.from}
            inlineEditorActive={editor !== undefined}
          >
            {(reveal, drag, show) => {
              // Order matters only with two or more cards in view, so the grip shows only then.
              return onMove && !editor && cards.length > 1 ? (
                <DragReorderList
                  items={cards}
                  itemKey={(card) => card.messageId}
                  isMoveDisabled={(card) => busyIds.has(MOVE_KEY) || busyIds.has(card.messageId)}
                  rowPresentation="plain"
                  liftFromRow
                  renderRow={(card, handle) => renderRow(card, reveal, show, handle)}
                  onMove={(move) => run(move.movedId, () => onMove(move), [MOVE_KEY], 'move')}
                  {...drag}
                />
              ) : (
                cards.map((card) => renderRow(card, reveal, show))
              )
            }}
          </MobileQueuedMessageScrollList>
        ) : null}
      </MobileNativeChatQueueFrame>
      {commandStop.sheet}
      <ActionSheetModal
        visible={askingClear}
        title={queuedCountLabel(clearAsk?.ids.length ?? 0, t)}
        actions={[
          {
            label: t('chat.queuedMessages.deleteAll', 'Delete all'),
            icon: Trash2,
            destructive: true,
            disabled: !askingClear || clearBusy,
            onPress: clearAll
          }
        ]}
        onClose={() => setClearAsk(clearAsk && { ...clearAsk, open: false })}
      />
      <ActionSheetModal
        visible={menuCard !== undefined}
        title={menuCard?.line}
        actions={[
          ...(menuCard && !menuCard.waitsForAgent && !(agentWorking && menuCard.automationRun)
            ? [
                {
                  id: 'sendNow',
                  label: menuInterrupts
                    ? t('session.queuedMessageCardRow.interrupt', 'Interrupt & send')
                    : t('session.queuedMessageCardRow.sendNow', 'Send now'),
                  ...(menuInterrupts
                    ? {
                        hint: t(
                          'session.queuedMessageCardRow.interruptHint',
                          "Stop the agent's current turn and send this message now"
                        )
                      }
                    : {}),
                  icon: menuInterrupts ? CircleStop : Send,
                  disabled: busyIds.has(menuCard.messageId) || steerHeld,
                  onPress: () => void run(menuCard.messageId, onSend)
                }
              ]
            : []),
          ...[commandStop.action(menuCard) ?? []].flat(),
          ...(menuCard?.from && menuSender && openSender && agentMessageSenderCanOpen(menuSender)
            ? [
                {
                  id: 'openSender',
                  label: t('chat.agentMessage.open', 'Open {{name}}', {
                    name:
                      menuSenderName ??
                      t('session.agentMessageAttribution.unnamedSender', 'an agent')
                  }),
                  icon: ArrowUpRight,
                  closeBeforePress: true,
                  onPress: () => {
                    if (menuCard.from) {
                      openSender(menuCard.from, menuSender)
                    }
                  }
                }
              ]
            : []),
          ...(menuCard?.text && unsentCopy ? [unsentCopy(menuCard.text)] : []),
          ...(menuCard?.command || menuCard?.notEditable
            ? []
            : [
                {
                  id: 'editMessage',
                  label: t('chat.queuedMessages.editMessage', 'Edit message'),
                  icon: Pencil,
                  disabled: !menuEditable,
                  // Runs once the sheet's Modal is gone, so the composer Edit fills can take focus.
                  closeBeforePress: true,
                  onPress: () => {
                    if (menuCard) {
                      void run(menuCard.messageId, onEdit, undefined, 'more')
                    }
                  }
                }
              ]),
          {
            id: 'deleteMessage',
            label: t('chat.queuedMessages.deleteMessage', 'Delete message'),
            icon: Trash2,
            destructive: true,
            disabled: menuCard === undefined || busyIds.has(menuCard.messageId),
            onPress: () => {
              if (menuCard) {
                void run(menuCard.messageId, onDelete, undefined, 'more')
              }
            }
          },
          ...(clearable && !pause && onClearAll && clearIds.length > 1
            ? [
                {
                  id: 'clearAll',
                  label: t('chat.queuedMessages.deleteAll', 'Delete all'),
                  icon: Trash2,
                  destructive: true,
                  disabled: clearBusy,
                  onPress: clearAll
                }
              ]
            : [])
        ]}
        onClose={() => setMenuFor(null)}
      />
    </MobileNativeChatQueueFrame>
  )
}
