// One item's page inside the bot panel, in the desktop's order: title, description (three lines, Show
// more), the close note, Status (what it waits on under it) and Snoozed while it is, Chat, Done means,
// Links, Activity, and the comment box docked at the bottom. The agent's question docks chat's answer
// card in the box's place. Up and down under the box step through the list it opened from, "4 of 6".
import { useCallback, useRef, useState } from 'react'
import { ScrollView, Text, View, type TextInputInstance } from 'react-native'
import { House, MessageSquare } from 'lucide-react-native'
import {
  BOTS_ITEM_ATTACHMENT_STAGING_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_ATTACHMENTS_RUNTIME_CAPABILITY,
  BOTS_ITEM_OWNER_EDIT_CAPABILITY,
  BOTS_ITEM_REASSIGN_CAPABILITY
} from '../../../../src/shared/bot-runtime-capabilities'
import { botItemAttachmentTarget } from '../../../../src/shared/agent-session/agent-session-attachments'
import { isBotItemLive, isBotItemSnoozed } from '../../../../src/shared/bots/bot-items'
import { botItemStatusName } from '../../../../src/shared/bots/bot-item-status-name'
import { isBotItemReplyingTo } from '../../../../src/shared/bots/bot-item-replying'
import { ListGroup, SectionHeader } from '../../components/list/ListGroup'
import { ListRow } from '../../components/list/ListRow'
import { MobileEdgeFade } from '../../components/list/MobileEdgeFade'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { MobileNativeChatFloatingControls } from '../../session/native-chat/lower-region/MobileNativeChatFloatingControls'
import { MobileBotTextButton } from '../MobileBotTextButton'
import {
  MobileBotItemAssigneeRow,
  MobileBotItemEditButton,
  MobileBotItemOwnerSheets,
  type MobileBotItemPageProps
} from './MobileBotItemOwnerControls'
import type { BotItemQuestionStepsSend } from '../../../../src/shared/bots/use-bot-item-question-steps'
import { mobileBotAvatarSource } from '../host-bot-row-facts'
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
import { useMobileBotItemLinks } from './MobileBotItemLinks'
import { botItemChatName } from './MobileBotItemSheets'
import { MobileBotItemStatusIcon } from './MobileBotItemStatusIcon'
import { formatPhoneSnoozeTime } from './bot-item-snooze-time'
import { useNow } from '../../hooks/use-now'
import { useKeyboardOcclusion } from '../../platform/keyboard/keyboard-occlusion'
import {
  useBotItemActivityFollow,
  useBotItemAnsweredThisVisit
} from './use-bot-item-activity-follow'
import { usePhoneBotItemView } from './use-phone-bot-item-view'
import { MobileBotItemPageHeader } from './MobileBotItemPageHeader'
import { MobileBotItemPageMissing } from './MobileBotItemPageMissing'
import { MobileBotItemStepRow } from './MobileBotItemStepRow'
import { useBotItemPageTitleScroll } from './use-bot-item-page-title-scroll'
import { MobileBotItemDescription } from './MobileBotItemDescription'
import { usePhoneBotItemPendingComments } from './use-phone-bot-item-pending-comments'
import { botItemCommentDraftKey, useBotItemCommentDraftEmpty } from './bot-item-comment-drafts'
import { useMobileNativeChatDraftInputs } from '../../session/native-chat/composer/drafts/mobile-native-chat-draft-inputs'
import { useBotItemQuestionSteps } from './use-phone-bot-item-question-steps'
import { MobileNativeChatComposerMenuHost } from '../../session/native-chat/composer/menus/MobileNativeChatComposerMenuHost'
import { mobileBotItemPageStyles } from './MobileBotItemPage.styles'

export function MobileBotItemPage(props: MobileBotItemPageProps) {
  const { client, hostKey, hostId, executionHost, bot, uid, reads, online, hostName } = props
  const { onBack, setSheet, onOpenChat, onOpenWorker, onOpenFile, onCommentBoxHeight } = props
  const { direct = false, stepper, showToast, showMachineBadge = false, allBotTargets } = props
  const { onItemMutated, onItemMovedAcrossHosts } = props
  const colors = useMobileColors()
  const styles = useThemedStyles(mobileBotItemPageStyles)
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  // One item on one host: its view, its pending comments and its asks' held answers.
  const itemKey = botItemAskCardKey(hostKey, bot.id, uid)
  const view = usePhoneBotItemView({ client, itemKey, uid, reads })
  const now = useNow(60_000)
  const lastEventId = view.events.at(-1)?.id ?? ''
  const takesImages = useRouteCapability(BOTS_ITEM_COMMENT_ATTACHMENTS_RUNTIME_CAPABILITY)
  const stagesImages = useRouteCapability(BOTS_ITEM_ATTACHMENT_STAGING_RUNTIME_CAPABILITY)
  const canEdit = useRouteCapability(BOTS_ITEM_OWNER_EDIT_CAPABILITY)
  const canReassign = useRouteCapability(BOTS_ITEM_REASSIGN_CAPABILITY)
  const [editOpen, setEditOpen] = useState(false)
  const [reassignOpen, setReassignOpen] = useState(false)
  const pending = usePhoneBotItemPendingComments({
    client,
    key: itemKey,
    uid,
    events: view.events,
    hostName,
    showToast,
    draftKey: botItemCommentDraftKey(hostId, uid),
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
    jump.jumpToTail()
  }
  // `waitingLine`: the question the comment box names, until a reply is on its way.
  // Its words and photos, as the comment box keeps them: a draft's start takes the line named then.
  const noWords = useBotItemCommentDraftEmpty(botItemCommentDraftKey(hostId, uid))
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
  const openAsk = view.item ? botItemOpenAsk(view.item, view.events) : null
  // A reply already on its way answers its question, before the host's read says so.
  const replying = pending.shown.some((entry) => isBotItemReplyingTo(entry, openAsk?.askId ?? null))
  const { askOpen, askShown, ...ask } = useMobileBotItemAskSlot({
    itemKey,
    ask: openAsk,
    online: online && !view.failed,
    replying,
    host: view.item ? { item: view.item, events: view.events } : null,
    send: quick,
    commentScope: `bot-item-comment:${uid}`,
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
  const item = view.item
  const titleScroll = useBotItemPageTitleScroll(jump)
  // The row under the box hides while the keyboard is up; the header then names the place itself.
  const keyboardUp = useKeyboardOcclusion() > 0
  const stepRow =
    stepper && !keyboardUp ? <MobileBotItemStepRow stepper={stepper} online={online} /> : null
  const back = (
    <MobileBotItemPageHeader
      item={item}
      stepper={stepRow ? null : stepper}
      titleScrolledAway={titleScroll.away}
      direct={direct}
      onBack={onBack}
      onTitlePress={item ? titleScroll.scrollToTop : undefined}
      trailingButtons={
        item && canEdit && online && !view.failed ? (
          <MobileBotItemEditButton onPress={() => setEditOpen(true)} />
        ) : undefined
      }
    />
  )
  if (!item) {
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
  const reassignTargets = allBotTargets ?? []
  const hasOtherTargets = reassignTargets.some(
    (target) =>
      (target.hostKey === hostKey && target.bot.id !== bot.id && canReassign) ||
      (target.hostKey !== hostKey && target.online)
  )
  const showAssignedRow = showMachineBadge || (!closed && hasOtherTargets)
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
              scrollEventThrottle={32}
            >
              <View style={[styles.head, !item.description && styles.titleOnly]}>
                <Text style={styles.title} onLayout={titleScroll.onTitleLayout}>
                  {item.title}
                </Text>
                {item.description ? <MobileBotItemDescription text={item.description} /> : null}
              </View>
              {view.failed ? (
                <ListGroup>
                  <ListRow
                    title={t('bots.items.readFailedShort', 'Couldn’t load items.')}
                    subtitle={t('bots.items.lastRead', 'Showing the last items read.')}
                    accessory={
                      <MobileBotTextButton
                        label={t('bots.items.retry', 'Retry')}
                        onPress={view.retry}
                      />
                    }
                  />
                </ListGroup>
              ) : null}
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
                      <MobileBotItemStatusIcon status={item.status} live={isBotItemLive(item)} />
                      <Text style={styles.valueText}>{botItemStatusName(item.status, t)}</Text>
                    </View>
                  }
                  picker
                  disabled={!online || view.failed}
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
                    disabled={!online || view.failed}
                    onPress={() => setSheet({ kind: 'snooze', items: [item] })}
                  />
                ) : null}
                {showAssignedRow ? (
                  <MobileBotItemAssigneeRow
                    item={item}
                    bot={bot}
                    hostName={hostName}
                    showMachineBadge={showMachineBadge}
                    canPick={!closed && hasOtherTargets}
                    disabled={!online || view.failed || closed || !hasOtherTargets}
                    onPress={() => setReassignOpen(true)}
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
                  onLoadEarlier={view.loadEarlier}
                  onExpandEarlier={jump.tail.releaseFollow}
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
          <View
            style={askShown ? styles.askDock : undefined}
            onLayout={(event) => onCommentBoxHeight(event.nativeEvent.layout.height)}
          >
            <View style={askShown ? styles.askSlot : styles.hidden}>{ask.card}</View>
            <MobileBotItemAskStrip prompt={ask.strip} />
            {/* Kept mounted under the card, so its draft and photos stay put. */}
            <View style={askShown ? styles.hidden : undefined}>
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
                online={online && !view.failed}
                // While the card holds the answer, the box is a plain comment: one place to type the answer.
                question={waitingQuestion}
                fieldRef={commentField}
                onSend={fromBox}
              />
            </View>
            {stepRow}
          </View>
        </MobileNativeChatComposerMenuHost>
        <MobileBotItemOwnerSheets
          item={item}
          bot={bot}
          hostKey={hostKey}
          hostName={hostName}
          client={client}
          allBotTargets={reassignTargets}
          canSameHostReassign={canReassign}
          editOpen={editOpen}
          reassignOpen={reassignOpen}
          onCloseEdit={() => setEditOpen(false)}
          onEditConflict={view.retry}
          onCloseReassign={() => setReassignOpen(false)}
          onMutated={() => {
            view.retry()
            onItemMutated?.()
          }}
          onMovedAcrossHosts={onItemMovedAcrossHosts}
          showToast={showToast}
        />
      </View>
    </MobileNativeChatOpenFileContext>
  )
}
