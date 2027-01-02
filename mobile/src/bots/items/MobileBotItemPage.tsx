// One item's page inside the bot panel, in the desktop's order: title, description (three lines, Show
// more), the close note, Status (what it waits on under it) and Snoozed while it is, Chat, Done means,
// Links, Activity, and the comment box docked at the bottom. The agent's question docks chat's answer
// card in the box's place. Up and down under the box step through the list it opened from, "4 of 6".
import { useCallback, useMemo, useRef, useState } from 'react'
import { ScrollView, Text, View, type HostInstance, type TextInputInstance } from 'react-native'
import { House, MessageSquare } from 'lucide-react-native'
import { SheetTopFade } from '../../components/bottom-drawer/sheet-top-fade'
import { usePageSurface } from '../../components/bottom-drawer/use-page-surface'
import type { ExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { Bot } from '../../../../src/shared/bot-types'
import {
  BOTS_ITEM_ATTACHMENT_STAGING_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_ATTACHMENTS_RUNTIME_CAPABILITY
} from '../../../../src/shared/bot-runtime-capabilities'
import { botItemAttachmentTarget } from '../../../../src/shared/agent-session/agent-session-attachments'
import {
  isBotItemLive,
  isBotItemSnoozed,
  type BotItem
} from '../../../../src/shared/bots/items/bot-items'
import { botItemEarlyQuestion } from '../../../../src/shared/bots/items/bot-item-question-view'
import { botItemStatusName } from '../../../../src/shared/bots/items/bot-item-status-name'
import { isBotItemReplyingTo } from '../../../../src/shared/bots/items/bot-item-replying'
import type { BotChatTreeWorker } from '../../../../src/shared/bots/chat-tree/bot-chat-tree'
import { ListGroup, SectionHeader } from '../../components/list/ListGroup'
import { ListRow } from '../../components/list/ListRow'
import { MobileEdgeFade } from '../../components/list/MobileEdgeFade'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useNavRailHasRoom } from '../../layout/nav-rail'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { MobileNativeChatFloatingControls } from '../../session/native-chat/lower-region/MobileNativeChatFloatingControls'
import type { BotItemQuestionStepsSend } from '../../../../src/shared/bots/items/use-bot-item-question-steps'
import { mobileBotAvatarSource } from '../host-bot-row-facts'
import type { PhoneBot } from '../core/host-bots-operations'
import { MobileBotItemActivity } from './MobileBotItemActivity'
import { MobileBotItemActivitySlot } from './MobileBotItemActivitySlot'
import { MobileBotItemPendingComments } from './MobileBotItemPendingComments'
import { ItemWaitChatOpener } from './MobileItemWaitLines'
import { MobileBotItemCommentBox } from './MobileBotItemCommentBox'
import { botItemOpenAsk, useMobileBotItemAskSlot } from './MobileBotItemAskCard'
import { botItemAskCardKey } from './bot-item-ask-card-drafts'
import { returnPhoneBotItemWords } from './phone-bot-item-refused-reply'
import { failToast } from '../../components/feedback/fail-toast'
import { useHeldBotItemMoves } from './bot-item-held-moves'
import { MobileNativeChatOpenFileContext } from '../../session/native-chat/links/mobile-native-chat-open-file-context'
import type { OpenBotItemFileOptions } from './bot-item-file-open'
import { useMobileBotItemLinks } from './MobileBotItemLinks'
import { botItemChatName, type BotItemSheet } from './MobileBotItemSheets'
import { MobileBotItemStatusIcon } from './MobileBotItemStatusIcon'
import { formatPhoneSnoozeTime } from './bot-item-snooze-time'
import { useNow } from '../../hooks/use-now'
import { useKeyboardOcclusion } from '../../platform/keyboard/keyboard-occlusion'
import { useMobileSessionKeyboardLift } from '../../terminal/session/input-controls/use-mobile-session-keyboard-lift'
import {
  useBotItemActivityFollow,
  useBotItemAnsweredThisVisit
} from './use-bot-item-activity-follow'
import { usePhoneBotItemView, useReadBotItemsAhead } from './use-phone-bot-item-view'
import type { PhoneBotItemStepper } from './use-phone-bot-item-walk'
import { MobileBotItemPageHeader } from './MobileBotItemPageHeader'
import { MobileBotItemPageMissing } from './MobileBotItemPageMissing'
import { MobileBotItemDock } from './MobileBotItemDock'
import { MobileBotItemStepRow } from './MobileBotItemStepRow'
import { useBotItemPageTitleScroll } from './use-bot-item-page-title-scroll'
import { MobileBotItemDescription } from './MobileBotItemDescription'
import {
  resendFailedBotItemAnswer,
  usePhoneBotItemPendingComments
} from './use-phone-bot-item-pending-comments'
import { botItemCommentDraftKey, useSavedBotItemCommentDrafts } from './bot-item-comment-drafts'
import { useMobileNativeChatDraftHasText } from '../../session/native-chat/composer/drafts/mobile-native-chat-draft-store'
import { useMobileNativeChatDraftInputs } from '../../session/native-chat/composer/drafts/mobile-native-chat-draft-inputs'
import { useBotItemQuestionSteps } from './use-phone-bot-item-question-steps'
import { MobileNativeChatRidingColumn } from '../../session/native-chat/composer/menus/MobileNativeChatRidingColumn'
import { mobileBotItemPageStyles } from './MobileBotItemPage.styles'
import { useHeldItemCloses, withHeldClose } from './needs-you-held-answers'

/** Your answer is on its way: the page moves on with it, before the host's read says so. */
function itemOnceAnswered(item: BotItem | null, replying: boolean): BotItem | null {
  return item?.status === 'needs_you' && replying ? { ...item, status: 'working' } : item
}

export function MobileBotItemPage({
  client,
  hostKey,
  hostId,
  executionHost,
  bot,
  uid,
  reads,
  online,
  hostName,
  direct = false,
  onBack,
  setSheet,
  onOpenChat,
  onOpenWorker,
  onOpenFile,
  onCommentBoxHeight,
  roomBelow,
  stepper,
  rowOf,
  isNew,
  onRead,
  showToast
}: {
  client: RpcClient | null
  /** The paired and execution host the item lives on; two hosts can hold the same bot and item ids. */
  hostKey: string
  /** That host's id, which the bot folder's file and skill reads go through. */
  hostId: string
  executionHost?: ExecutionHostId
  bot: Pick<
    PhoneBot,
    'id' | 'name' | 'folderWorkspaceId' | 'agent' | 'avatar' | 'avatarColor' | 'avatarOutfit'
  > &
    Pick<Bot, 'shareViewer'>
  uid: string
  /** Up and down through the list the item opened from; null when it opened from elsewhere. */
  stepper: PhoneBotItemStepper | null
  /** An item as the list shows it, drawn at once while its page is read; null when it isn't listed. */
  rowOf: (uid: string) => BotItem | null
  /** It changed since the owner last looked. */
  isNew: (row: BotItem) => boolean
  onRead: (item: BotItem) => void
  showToast: (message: string) => void
  reads: number
  online: boolean
  hostName: string
  /** Opened with no list behind it, so Back names none. */
  direct?: boolean
  onBack: () => void
  setSheet: (sheet: BotItemSheet) => void
  onOpenChat: (item: BotItem, chatId?: string) => void
  onOpenWorker: (worker: BotChatTreeWorker) => void
  onOpenFile: (path: string, options?: OpenBotItemFileOptions) => void
  /** The docked box's height, so a toast sits just above it. */
  onCommentBoxHeight: (height: number) => void
  /** What its parent keeps clear under the page; left out in a sheet, which lifts the page for the keyboard. */
  roomBelow?: number
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(mobileBotItemPageStyles)
  const surface = usePageSurface()
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  // One item on one host: its view, its pending comments and its asks' held answers.
  const itemKey = botItemAskCardKey(hostKey, bot.id, uid)
  const draftKey = botItemCommentDraftKey(itemKey)
  useSavedBotItemCommentDrafts(draftKey)
  const row = rowOf(uid)
  const view = usePhoneBotItemView({ client, itemKey, uid, row, reads, isNew, onRead })
  const closes = useHeldItemCloses(hostKey)
  const { draw: drawMove } = useHeldBotItemMoves(hostKey)
  const afterClose = useMemo(
    // A row comes from its list as drawn, its close already on it.
    () => (view.item && !view.fromRow ? withHeldClose(view.item, closes) : view.item),
    [view.item, view.fromRow, closes]
  )
  const item = afterClose && drawMove(afterClose)
  const now = useNow(60_000)
  const takesImages = useRouteCapability(BOTS_ITEM_COMMENT_ATTACHMENTS_RUNTIME_CAPABILITY)
  const stagesImages = useRouteCapability(BOTS_ITEM_ATTACHMENT_STAGING_RUNTIME_CAPABILITY)
  const pending = usePhoneBotItemPendingComments({
    client,
    key: itemKey,
    uid,
    events: view.events,
    reading: view.fromRow && !view.failed,
    hostName,
    showToast,
    draftKey,
    shareViewer: bot.shareViewer
  })
  // Its newest activity comes first only while the owner hasn't seen it, and a question is docked in sight.
  const [fromTop] = useState(() => {
    const question = row && botItemEarlyQuestion(row)
    return row !== null && (!isNew(row) || Boolean(question && botItemOpenAsk(row, question)))
  })
  const jump = useBotItemActivityFollow({
    scopeKey: itemKey,
    hasItems: view.events.length + pending.shown.length > 0,
    fromTop
  })
  useReadBotItemsAhead(
    online && !view.fromRow ? client : null,
    stepper?.near ?? [],
    (next) => botItemAskCardKey(hostKey, next.owner.botId, next.uid),
    rowOf
  )
  const answered = useBotItemAnsweredThisVisit(itemKey)
  // From the comment box or the answer card: shown at once, then sent to the host.
  const sendComment: BotItemQuestionStepsSend = (text, paths = [], questionId, ...rest) => {
    if (questionId) {
      answered.mark(questionId)
    }
    pending.send(text, paths, view.lastEventId, questionId, ...rest)
    if (askShown) {
      jump.landAtTail()
    } else {
      jump.jumpToTail()
    }
  }
  // `waitingLine`: the question the comment box names, until a reply is on its way.
  // Its words and photos, as the comment box keeps them: a draft's start takes the line named then.
  const hasWords = useMobileNativeChatDraftHasText(draftKey)
  const photos = useMobileNativeChatDraftInputs(draftKey, 'images')
  const boxEmpty = !hasWords && photos.length === 0
  const { sent, quick, fromBox, waitingLine, replyMark } = useBotItemQuestionSteps(
    itemKey,
    view.askKnown ? view.item : null,
    view.events,
    sendComment,
    pending.shown,
    boxEmpty
  )
  const openAsk = useMemo(
    () => (view.item && view.askKnown ? botItemOpenAsk(view.item, view.events) : null),
    [view.askKnown, view.item, view.events]
  )
  // A reply already on its way answers its question, and a close held here ends it, before the host's
  // read says so.
  const replying =
    afterClose !== view.item ||
    pending.shown.some((entry) => isBotItemReplyingTo(entry, openAsk?.askId ?? null))
  // An answer to an earlier question is still out: refused, its words come back to the comment box.
  const answeringEarlier = pending.shown.some(
    ({ failed, eventId, origin }) =>
      !failed && eventId === null && origin !== undefined && origin !== openAsk?.askId
  )
  const rides = roomBelow !== undefined
  const columnRef = useRef<HostInstance>(null)
  const keyboardLift = useMobileSessionKeyboardLift(roomBelow ?? 0, columnRef, rides)
  const commentField = useRef<TextInputInstance>(null)
  const { askOpen, askShown, ...ask } = useMobileBotItemAskSlot({
    itemKey,
    ask: openAsk,
    online,
    hostName,
    replying,
    answeringEarlier,
    host: view.item && !view.fromRow ? { item: view.item, events: view.events } : null,
    send: (text, answering) => {
      if (resendFailedBotItemAnswer(pending, answering.askId, text)) {
        answered.mark(answering.askId)
        jump.landAtTail()
      } else {
        quick(text, answering)
      }
    },
    onWordsLeft: ({ words, replaced }) => {
      returnPhoneBotItemWords(itemKey, draftKey, words)
      // Typing goes on where the words went.
      if (keyboardLift > 0) {
        commentField.current?.focus()
      }
      if (replaced) {
        failToast(
          showToast,
          t('bots.items.ask.replaced', 'The agent asked a new question. Read it, then reply.')
        )
      }
    },
    commentScope: `bot-item-comment:${itemKey}`,
    hasDraft: !boxEmpty
  })
  const allowHostFiles = !bot.shareViewer
  // Links stay confined, attachment cards use the store route, and owner comments open host files.
  const openLinkFile = useCallback((path: string) => onOpenFile(path), [onOpenFile])
  const openAttachmentFile = useCallback(
    (path: string) => onOpenFile(path, { attachment: true }),
    [onOpenFile]
  )
  const openCommentFile = useCallback(
    (path: string) => onOpenFile(path, { allowHostFiles }),
    [onOpenFile, allowHostFiles]
  )
  const links = useMobileBotItemLinks({
    bot,
    links: view.item?.links,
    showToast,
    onOpenWorker,
    onOpenFile: openLinkFile
  })
  const shownItem = itemOnceAnswered(item, replying)
  const titleScroll = useBotItemPageTitleScroll(jump)
  // The keyboard covers the row under the box, or in a sheet hides it; the header then names the place itself.
  const keyboardUp = useKeyboardOcclusion() > 0
  const [stepRowHeight, setStepRowHeight] = useState(0)
  const inRail = useNavRailHasRoom()
  const covered = stepper && !inRail ? stepRowHeight : 0
  const columnPad = rides ? Math.max(0, keyboardLift - covered) : undefined
  const stepRow =
    stepper && !inRail && (rides || !keyboardUp) ? (
      <View onLayout={(event) => setStepRowHeight(event.nativeEvent.layout.height)}>
        <MobileBotItemStepRow stepper={stepper} online={online} />
      </View>
    ) : null
  const back = (
    <MobileBotItemPageHeader
      item={shownItem}
      stepper={keyboardUp ? stepper : null}
      steps={
        inRail && stepper && !keyboardUp ? (
          <MobileBotItemStepRow stepper={stepper} online={online} inRail />
        ) : null
      }
      titleScrolledAway={titleScroll.away}
      direct={direct}
      onBack={onBack}
      onTitlePress={item ? titleScroll.scrollToTop : undefined}
    />
  )
  if (!item || !shownItem) {
    return (
      <View style={[styles.page, { backgroundColor: surface }]}>
        {back}
        <MobileBotItemPageMissing
          failed={view.failed}
          notFound={view.notFound}
          hostName={hostName}
          onRetry={view.retry}
        />
        {/* Measured as the dock is, so a toast sits above the row. */}
        <View onLayout={(event) => onCommentBoxHeight(event.nativeEvent.layout.height)}>
          {stepRow}
        </View>
      </View>
    )
  }
  const cards = {
    viewer: bot,
    attachments: { client, onOpenFile: openAttachmentFile },
    botAvatar: mobileBotAvatarSource(bot)
  }
  const chatTitle = botItemChatName(item, t)
  const ChatIcon = item.chat.kind === 'home' || item.chat.gone === true ? House : MessageSquare
  const closed = item.status === 'done' || item.status === 'canceled'
  const attachTo = stagesImages
    ? botItemAttachmentTarget(item.uid)
    : takesImages && !item.chat.gone
      ? item.chat.id
      : null
  const waitingQuestion =
    waitingLine && !replying && !answeringEarlier && !askOpen
      ? { ...waitingLine, asker: item.owner.name ?? bot.name }
      : null
  return links.around(
    // Owner comments and description open host paths like chat; shared-bot teammates stay confined.
    <MobileNativeChatOpenFileContext value={openCommentFile}>
      <View style={[styles.page, { backgroundColor: surface }]}>
        {back}
        <MobileNativeChatRidingColumn
          columnRef={columnRef}
          keyboardLift={columnPad}
          below={(roomBelow ?? 0) + covered}
        >
          <View style={styles.scroll}>
            <SheetTopFade list={titleScroll.list} />
            <ScrollView
              ref={titleScroll.ref}
              style={styles.scroll}
              contentContainerStyle={styles.content}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              onContentSizeChange={jump.onContentSizeChange}
              onLayout={jump.onLayout}
              onScroll={titleScroll.onScroll}
              onScrollToTop={jump.tail.releaseFollow}
              onScrollBeginDrag={jump.tail.beginUserScroll}
              onScrollEndDrag={jump.tail.endUserDrag}
              onMomentumScrollBegin={jump.tail.beginMomentum}
              onMomentumScrollEnd={jump.tail.endMomentum}
              // Every frame: earlier activity moves the view from the last offset reported.
              scrollEventThrottle={1}
            >
              <View style={[styles.head, !item.description && styles.titleOnly]}>
                <Text style={styles.title} onLayout={titleScroll.onTitleLayout}>
                  {item.title}
                </Text>
                {item.description ? <MobileBotItemDescription text={item.description} /> : null}
              </View>
              {closed && item.closeNote ? (
                <View style={styles.note}>
                  <Text style={styles.noteText}>
                    {item.status === 'canceled'
                      ? t('bots.items.view.canceledNote', 'Canceled:')
                      : t('bots.items.view.doneNote', 'Done:')}{' '}
                    <Text style={styles.noteBody}>{item.closeNote}</Text>
                  </Text>
                </View>
              ) : null}
              <ListGroup>
                <ListRow
                  title={t('bots.items.field.status', 'Status')}
                  {...(item.status === 'waiting' && item.wait
                    ? { subtitle: item.wait.text, subtitleLines: 0 }
                    : {})}
                  accessory={
                    <View style={styles.value}>
                      <MobileBotItemStatusIcon
                        status={shownItem.status}
                        live={isBotItemLive(shownItem)}
                      />
                      <Text style={styles.valueText}>{botItemStatusName(shownItem.status, t)}</Text>
                    </View>
                  }
                  picker
                  disabled={!online}
                  onPress={() => setSheet({ kind: 'status', item })}
                />
                {item.snoozedUntil !== null && isBotItemSnoozed(item, now) ? (
                  <ListRow
                    title={t('bots.items.field.snoozed', 'Snoozed')}
                    accessory={
                      <Text style={styles.valueText}>
                        {t('bots.items.snooze.rowUntil', 'until {{when}}', {
                          when: formatPhoneSnoozeTime(item.snoozedUntil, now, intlLocale)
                        })}
                      </Text>
                    }
                    picker
                    disabled={!online}
                    onPress={() => setSheet({ kind: 'snooze', items: [item] })}
                  />
                ) : null}
                <ListRow
                  title={t('bots.items.field.chat', 'Chat')}
                  accessory={
                    <View style={styles.value}>
                      <ChatIcon size={14} color={colors.textSecondary} />
                      <Text style={styles.valueText} numberOfLines={1}>
                        {chatTitle}
                      </Text>
                    </View>
                  }
                  navigates
                  onPress={() => onOpenChat(item)}
                />
              </ListGroup>
              {item.doneMeans ? (
                <View style={[styles.note, styles.doneMeans]}>
                  <Text style={styles.doneMeansLabel}>
                    {t('bots.items.field.doneMeans', 'Done means')}
                  </Text>
                  <Text style={styles.doneMeansText}>{item.doneMeans}</Text>
                </View>
              ) : null}
              {links.section}
              <SectionHeader title={t('bots.items.view.activity', 'Activity')} />
              <MobileBotItemActivitySlot
                view={view}
                hostName={hostName}
                pending={
                  <MobileBotItemPendingComments
                    {...cards}
                    item={item}
                    pending={pending}
                    sent={sent}
                  />
                }
              >
                <ItemWaitChatOpener value={(chatId) => onOpenChat(item, chatId)}>
                  <MobileBotItemActivity
                    {...cards}
                    item={item}
                    events={view.events}
                    botName={item.owner.name ?? bot.name}
                    pending={pending}
                    onReveal={jump.center}
                    sent={sent}
                    answeredThisVisit={answered.ids}
                    asking={askOpen || answeringEarlier}
                    hasEarlier={view.hasEarlier}
                    earlierFailed={view.earlierFailed}
                    onLoadEarlier={view.loadEarlier}
                    onExpandEarlier={jump.tail.releaseFollow}
                    onEarlierShown={jump.onEarlierShown}
                  />
                </ItemWaitChatOpener>
              </MobileBotItemActivitySlot>
            </ScrollView>
            {/* A soft edge over the comment box: activity scrolling under it reads as more below. */}
            <MobileEdgeFade edge="bottom" color={surface} />
            <MobileNativeChatFloatingControls
              showJumpToTail={jump.tail.showJumpToTail}
              onJumpToTail={jump.jumpToTail}
            />
          </View>
          <MobileBotItemDock
            asking={askShown}
            typing={keyboardLift > 0}
            pad={columnPad ?? 0}
            card={ask.card}
            strip={ask.strip}
            stepRow={stepRow}
            stepRowHeight={covered}
            onHeight={onCommentBoxHeight}
          >
            <MobileBotItemCommentBox
              hidden={askShown}
              {...{
                client,
                item,
                hostName,
                replyMark,
                attachTo,
                hostKey,
                hostId,
                executionHost,
                bot,
                showToast
              }}
              online={online}
              // While the card holds the answer, the box is a plain comment: one place to type the answer.
              question={waitingQuestion}
              fieldRef={commentField}
              onSend={fromBox}
            />
          </MobileBotItemDock>
        </MobileNativeChatRidingColumn>
      </View>
    </MobileNativeChatOpenFileContext>
  )
}
