// One item's page inside the bot panel, in the desktop's order: title, description (three lines, Show
// more), the close note, Status (what it waits on under it) and Snoozed while it is, Chat, Done means,
// Links, Activity, and the comment box docked at the bottom. The agent's question docks chat's answer
// card in the box's place. Up and down under the box step through the list it opened from, "4 of 6".
import { useCallback, useEffect, useMemo, useRef } from 'react'
import {
  ScrollView,
  Text,
  View,
  type LayoutChangeEvent,
  type TextInputInstance
} from 'react-native'
import { House, MessageSquare } from 'lucide-react-native'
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
import { botItemStatusName } from '../../../../src/shared/bots/items/bot-item-status-name'
import { isBotItemReplyingTo } from '../../../../src/shared/bots/items/bot-item-replying'
import type { BotChatTreeWorker } from '../../../../src/shared/bots/chat-tree/bot-chat-tree'
import { ListGroup, SectionHeader } from '../../components/list/ListGroup'
import { ListRow } from '../../components/list/ListRow'
import { MobileEdgeFade } from '../../components/list/MobileEdgeFade'
import { KeptFold, MovingRows, useDockRoom } from '../../components/list/moving-rows'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { MobileNativeChatFloatingControls } from '../../session/native-chat/lower-region/MobileNativeChatFloatingControls'
import type { BotItemQuestionStepsSend } from '../../../../src/shared/bots/items/use-bot-item-question-steps'
import { mobileBotAvatarSource } from '../host-bot-row-facts'
import type { PhoneBot } from '../core/host-bots-operations'
import { MobileBotItemActivity } from './MobileBotItemActivity'
import { ItemWaitChatOpener } from './MobileItemWaitLines'
import { MobileBotItemCommentBox } from './MobileBotItemCommentBox'
import {
  MobileBotItemAskStrip,
  botItemOpenAsk,
  useMobileBotItemAskSlot
} from './MobileBotItemAskCard'
import { botItemAskCardKey } from './bot-item-ask-card-drafts'
import { MobileNativeChatOpenFileContext } from '../../session/native-chat/links/mobile-native-chat-open-file-context'
import type { OpenBotItemFileOptions } from './bot-item-file-open'
import { useMobileBotItemLinks } from './MobileBotItemLinks'
import { botItemChatName, type BotItemSheet } from './MobileBotItemSheets'
import { MobileBotItemStatusIcon } from './MobileBotItemStatusIcon'
import { formatPhoneSnoozeTime } from './bot-item-snooze-time'
import { useNow } from '../../hooks/use-now'
import { useKeyboardOcclusion } from '../../platform/keyboard/keyboard-occlusion'
import {
  useBotItemActivityFollow,
  useBotItemAnsweredThisVisit
} from './use-bot-item-activity-follow'
import { usePhoneBotItemView } from './use-phone-bot-item-view'
import type { PhoneBotItemStepper } from './use-phone-bot-item-walk'
import { MobileBotItemPageHeader } from './MobileBotItemPageHeader'
import { MobileBotItemPageMissing } from './MobileBotItemPageMissing'
import { ITEM_STEP_ROW_HEIGHT, MobileBotItemStepRow } from './MobileBotItemStepRow'
import { useBotItemPageTitleScroll } from './use-bot-item-page-title-scroll'
import { MobileBotItemDescription } from './MobileBotItemDescription'
import { usePhoneBotItemPendingComments } from './use-phone-bot-item-pending-comments'
import { useBotItemCommentDraftEmpty } from './bot-item-comment-drafts'
import { useMobileNativeChatDraftInputs } from '../../session/native-chat/composer/drafts/mobile-native-chat-draft-inputs'
import { useBotItemQuestionSteps } from './use-phone-bot-item-question-steps'
import { MobileNativeChatComposerMenuHost } from '../../session/native-chat/composer/menus/MobileNativeChatComposerMenuHost'
import { mobileBotItemPageStyles } from './MobileBotItemPage.styles'
import { useHeldItemCloses, withHeldClose } from './needs-you-held-answers'

// The panel draws again for each height the dock reports, so it hears only the one it settles at.
const DOCK_SETTLED_MS = 60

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
  stepper,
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
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(mobileBotItemPageStyles)
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  // One item on one host: its view, its pending comments and its asks' held answers.
  const itemKey = botItemAskCardKey(hostKey, bot.id, uid)
  const view = usePhoneBotItemView({ client, itemKey, uid, reads })
  const closes = useHeldItemCloses(view.item ? [view.item] : [])
  const item = useMemo(() => view.item && withHeldClose(view.item, closes), [view.item, closes])
  const now = useNow(60_000)
  const lastEventId = view.events.at(-1)?.id ?? ''
  const takesImages = useRouteCapability(BOTS_ITEM_COMMENT_ATTACHMENTS_RUNTIME_CAPABILITY)
  const stagesImages = useRouteCapability(BOTS_ITEM_ATTACHMENT_STAGING_RUNTIME_CAPABILITY)
  const pending = usePhoneBotItemPendingComments({
    client,
    key: itemKey,
    uid,
    events: view.events,
    hostName,
    showToast,
    draftKey: itemKey,
    shareViewer: bot.shareViewer
  })
  // From the comment box or the answer card: shown at once, then sent to the host.
  const jump = useBotItemActivityFollow({
    scopeKey: itemKey,
    hasItems: view.events.length + pending.shown.length > 0
  })
  const answered = useBotItemAnsweredThisVisit(itemKey)
  const sendComment: BotItemQuestionStepsSend = (text, paths = [], questionId, ...rest) => {
    if (questionId) {
      answered.mark(questionId)
    }
    pending.send(text, paths, lastEventId || null, questionId, ...rest)
    if (askShown) {
      jump.landAtTail()
    } else {
      jump.jumpToTail()
    }
  }
  // `waitingLine`: the question the comment box names, until a reply is on its way.
  // Its words and photos, as the comment box keeps them: a draft's start takes the line named then.
  const noWords = useBotItemCommentDraftEmpty(itemKey)
  const photos = useMobileNativeChatDraftInputs(uid, 'images')
  const boxEmpty = noWords && photos.length === 0
  const { sent, quick, fromBox, waitingLine, replyMark } = useBotItemQuestionSteps(
    itemKey,
    view.item,
    view.events,
    sendComment,
    pending.shown,
    boxEmpty
  )
  const openAsk = useMemo(
    () => (view.item ? botItemOpenAsk(view.item, view.events) : null),
    [view.item, view.events]
  )
  // A reply already on its way answers its question, and a close held here ends it, before the host's
  // read says so.
  const replying =
    item !== view.item ||
    pending.shown.some((entry) => isBotItemReplyingTo(entry, openAsk?.askId ?? null))
  const { askOpen, askShown, ...ask } = useMobileBotItemAskSlot({
    itemKey,
    ask: openAsk,
    online,
    replying,
    host: view.item ? { item: view.item, events: view.events } : null,
    send: quick,
    commentScope: `bot-item-comment:${itemKey}`,
    hasDraft: !boxEmpty
  })
  const commentField = useRef<TextInputInstance>(null)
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
    onOpenWorker,
    onOpenFile: openLinkFile
  })
  const shownItem = itemOnceAnswered(item, replying)
  const dockSettles = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(dockSettles.current), [])
  const onDockLayout = ({ nativeEvent }: LayoutChangeEvent) => {
    clearTimeout(dockSettles.current)
    dockSettles.current = setTimeout(
      () => onCommentBoxHeight(nativeEvent.layout.height),
      DOCK_SETTLED_MS
    )
  }
  const titleScroll = useBotItemPageTitleScroll(jump)
  // The row under the box hides while the keyboard is up; the header then names the place itself.
  const keyboardUp = useKeyboardOcclusion() > 0
  const stepRow =
    stepper && !keyboardUp ? <MobileBotItemStepRow stepper={stepper} online={online} /> : null
  const stepRowHeight = stepRow ? ITEM_STEP_ROW_HEIGHT : 0
  // As the dock's own cap leaves the card.
  const { room, probe } = useDockRoom(0.6, stepRowHeight)
  const back = (
    <MobileBotItemPageHeader
      item={shownItem}
      stepper={stepRow ? null : stepper}
      titleScrolledAway={titleScroll.away}
      direct={direct}
      onBack={onBack}
      onTitlePress={item ? titleScroll.scrollToTop : undefined}
    />
  )
  if (!item || !shownItem) {
    return (
      <View style={styles.page}>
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
  const chatTitle = botItemChatName(item, t)
  const ChatIcon = item.chat.kind === 'home' || item.chat.gone === true ? House : MessageSquare
  const closed = item.status === 'done' || item.status === 'canceled'
  const attachTo = stagesImages
    ? botItemAttachmentTarget(item.uid)
    : takesImages && !item.chat.gone
      ? item.chat.id
      : null
  const waitingQuestion =
    waitingLine && !replying && !askOpen
      ? { ...waitingLine, asker: item.owner.name ?? bot.name }
      : null
  return links.around(
    // Owner comments and description open host paths like chat; shared-bot teammates stay confined.
    <MobileNativeChatOpenFileContext value={openCommentFile}>
      <View style={styles.page}>
        {back}
        <MobileNativeChatComposerMenuHost style={styles.scroll}>
          <View style={styles.scroll}>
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
              <ItemWaitChatOpener value={(chatId) => onOpenChat(item, chatId)}>
                <MobileBotItemActivity
                  viewer={bot}
                  item={item}
                  events={view.events}
                  botName={item.owner.name ?? bot.name}
                  attachments={{ client, onOpenFile: openAttachmentFile }}
                  botAvatar={mobileBotAvatarSource(bot)}
                  pending={pending}
                  onReveal={jump.center}
                  sent={sent}
                  answeredThisVisit={answered.ids}
                  asking={askOpen}
                  hasEarlier={view.hasEarlier}
                  earlierFailed={view.earlierFailed}
                  onLoadEarlier={view.loadEarlier}
                  onExpandEarlier={jump.tail.releaseFollow}
                  onEarlierShown={jump.onEarlierShown}
                />
              </ItemWaitChatOpener>
            </ScrollView>
            {/* A soft edge over the comment box: activity scrolling under it reads as more below. */}
            <MobileEdgeFade edge="bottom" color={colors.sheetSurface} />
            <MobileNativeChatFloatingControls
              showJumpToTail={jump.tail.showJumpToTail}
              onJumpToTail={jump.jumpToTail}
            />
          </View>
          {probe}
          <View style={askShown ? styles.askDock : undefined} onLayout={onDockLayout}>
            <View style={styles.askSlot}>
              <KeptFold
                open={askShown}
                room={room}
                // A toast over it lifts with it, not once it is there.
                onOpens={(height) => onCommentBoxHeight(height + stepRowHeight)}
              >
                {ask.card}
              </KeptFold>
            </View>
            <MovingRows taps>
              {ask.strip ? <MobileBotItemAskStrip key="strip" prompt={ask.strip} /> : null}
            </MovingRows>
            <KeptFold open={!askShown}>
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
            </KeptFold>
            {stepRow}
          </View>
        </MobileNativeChatComposerMenuHost>
      </View>
    </MobileNativeChatOpenFileContext>
  )
}
