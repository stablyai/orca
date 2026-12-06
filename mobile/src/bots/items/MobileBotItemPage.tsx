// One item's page inside the bot panel, in the desktop's order: title, description (three lines, Show
// more), the close note, Status (what it waits on under it) and Snoozed while it is, Chat, Done means,
// Links, Activity, and the comment box docked at the bottom. The agent's question docks chat's answer
// card in the box's place. Back returns to the list; up and down step through it, "4 of 6".
import { useRef } from 'react'
import type { TextInputInstance } from 'react-native'
import { CircleAlert, House, MessageSquare } from 'lucide-react-native'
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
} from '../../../../src/shared/bots/bot-items'
import { botItemStatusName } from '../../../../src/shared/bots/bot-item-status-name'
import { isBotItemReplyingTo } from '../../../../src/shared/bots/bot-item-replying'
import type { BotChatTreeWorker } from '../../../../src/shared/bots/bot-chat-tree'
import { ListGroup } from '../../components/list/ListGroup'
import { ListRow as GroupRow } from '../../components/list/ListRow'
import { MobileEdgeFade } from '../../components/list/MobileEdgeFade'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { EmptyState } from '../../ui/components/EmptyState'
import { ListRow } from '../../ui/components/ListRow'
import { ListSection } from '../../ui/components/ListSection'
import { Spinner } from '../../ui/components/Progress'
import { Text } from '../../ui/components/Text'
import { Icon } from '../../ui/icon'
import { cn, ScrollView, styled, View } from '../../ui/primitives'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { MobileNativeChatFloatingControls } from '../../session/native-chat/lower-region/MobileNativeChatFloatingControls'
import { MobileBotTextButton } from '../MobileBotTextButton'
import type { BotItemQuestionStepsSend } from '../../../../src/shared/bots/use-bot-item-question-steps'
import { mobileBotAvatarSource } from '../host-bot-row-facts'
import type { PhoneBot } from '../host-bots-operations'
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
import { botItemChatName, type BotItemSheet } from './MobileBotItemSheets'
import { MobileBotItemStatusIcon } from './MobileBotItemStatusIcon'
import { formatPhoneSnoozeTime } from './bot-item-snooze-time'
import { useNow } from '../../hooks/use-now'
import { useBotItemActivityFollow } from './use-bot-item-activity-follow'
import { usePhoneBotItemView } from './use-phone-bot-item-view'
import type { PhoneBotItemStepper } from './use-phone-bot-item-walk'
import { MobileBotItemPageHeader } from './MobileBotItemPageHeader'
import { MobileBotItemDescription } from './MobileBotItemDescription'
import { usePhoneBotItemPendingComments } from './use-phone-bot-item-pending-comments'
import { botItemCommentDraftKey, useBotItemCommentDraftEmpty } from './bot-item-comment-drafts'
import { useMobileNativeChatDraftInputs } from '../../session/native-chat/composer/drafts/mobile-native-chat-draft-inputs'
import { useBotItemQuestionSteps } from './use-phone-bot-item-question-steps'
import { MobileNativeChatComposerMenuHost } from '../../session/native-chat/composer/menus/MobileNativeChatComposerMenuHost'

// The host lays out by style; className reaches it as one.
const MenuHost = styled(MobileNativeChatComposerMenuHost)

export function MobileBotItemPage({
  client,
  hostKey,
  hostId,
  bot,
  uid,
  reads,
  online,
  hostName,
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
  onBack: () => void
  setSheet: (sheet: BotItemSheet) => void
  onOpenChat: (item: BotItem, chatId?: string) => void
  onOpenWorker: (worker: BotChatTreeWorker) => void
  onOpenFile: (path: string) => void
  /** The docked box's height, so a toast sits just above it. */
  onCommentBoxHeight: (height: number) => void
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const view = usePhoneBotItemView({ client, uid, reads })
  const now = useNow(60_000)
  const lastEventId = view.events.at(-1)?.id ?? ''
  const takesImages = useRouteCapability(BOTS_ITEM_COMMENT_ATTACHMENTS_RUNTIME_CAPABILITY)
  const stagesImages = useRouteCapability(BOTS_ITEM_ATTACHMENT_STAGING_RUNTIME_CAPABILITY)
  // One item on one host: its pending comments and its asks' held answers.
  const itemKey = botItemAskCardKey(hostKey, bot.id, uid)
  const pending = usePhoneBotItemPendingComments({
    client,
    key: itemKey,
    uid,
    events: view.events,
    hostName,
    showToast,
    draftKey: botItemCommentDraftKey(hostId, uid),
    refresh: view.retry
  })
  // From the comment box or the answer card: shown at once, then sent to the host.
  const jump = useBotItemActivityFollow({
    scopeKey: itemKey,
    hasItems: view.events.length + pending.shown.length > 0
  })
  const sendComment: BotItemQuestionStepsSend = (text, paths = [], ...rest) => {
    pending.send(text, paths, lastEventId || null, ...rest)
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
    loaded: view.item !== null,
    host: view.item ? { item: view.item, events: view.events } : null,
    onOpenWithCard: jump.top,
    send: quick,
    commentScope: `bot-item-comment:${uid}`,
    hasDraft: !boxEmpty
  })
  const commentField = useRef<TextInputInstance>(null)
  const links = useMobileBotItemLinks({ bot, links: view.item?.links, onOpenWorker, onOpenFile })
  const item = view.item
  const back = (
    <MobileBotItemPageHeader item={item} stepper={stepper} online={online} onBack={onBack} />
  )
  if (!item) {
    return (
      <View className="flex-1 bg-popover">
        {back}
        {view.failed ? (
          <EmptyState
            icon={CircleAlert}
            title={t('bots.items.open.failed', 'Couldn’t open this item.')}
            body={
              view.notFound
                ? t(
                    'bots.items.open.notFound',
                    '{{host}} didn’t find it. It may belong to a bot on another computer.',
                    { host: hostName }
                  )
                : t('bots.items.open.noAnswer', '{{host}} didn’t answer.', { host: hostName })
            }
            action={{ label: t('bots.items.retry', 'Retry'), onPress: view.retry }}
          />
        ) : (
          <View className="flex-1 items-center justify-center">
            <Spinner label={t('bots.items.loading', 'Loading items…')} />
          </View>
        )}
      </View>
    )
  }
  const chatTitle = botItemChatName(item, t)
  const ChatIcon = item.chat.kind === 'home' || item.chat.gone === true ? House : MessageSquare
  const closed = item.status === 'done' || item.status === 'canceled'
  return links.around(
    // Paths in the item's text open as the item's file links do, as chat's do in chat.
    <MobileNativeChatOpenFileContext value={onOpenFile}>
      <View className="flex-1 bg-popover">
        {back}
        <MenuHost className="flex-1">
          <View className="flex-1">
            <ScrollView
              ref={jump.ref}
              className="flex-1"
              contentContainerClassName="pb-4"
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              onContentSizeChange={jump.onContentSizeChange}
              onLayout={jump.onLayout}
              onScroll={jump.onScroll}
              onScrollToTop={jump.tail.releaseFollow}
              onScrollBeginDrag={jump.tail.beginUserScroll}
              onScrollEndDrag={jump.tail.endUserDrag}
              onMomentumScrollBegin={jump.tail.beginMomentum}
              onMomentumScrollEnd={jump.tail.endMomentum}
              scrollEventThrottle={32}
            >
              {/* Its text on the rows' text edge; a description brings its own bottom pad (or its Show
                  more row, whose height is that space). */}
              <View className={cn('gap-1 px-4 pt-4', !item.description && 'pb-2')}>
                <Text variant="title">{item.title}</Text>
                {item.description ? <MobileBotItemDescription text={item.description} /> : null}
              </View>
              {view.failed ? (
                <View className="-mx-4">
                  <ListSection>
                    <ListRow
                      title={t('bots.items.readFailedShort', 'Couldn’t load items.')}
                      subtitle={t('bots.items.lastRead', 'Showing the last items read.')}
                      subtitleLines={2}
                      trailing={
                        <MobileBotTextButton
                          label={t('bots.items.retry', 'Retry')}
                          onPress={view.retry}
                        />
                      }
                    />
                  </ListSection>
                </View>
              ) : null}
              {closed && item.closeNote ? (
                <View className="mt-6 rounded-lg bg-card px-4 py-3">
                  <Text variant="footnote" tone="muted">
                    {item.status === 'canceled'
                      ? t('bots.items.view.canceledNote', 'Canceled:')
                      : t('bots.items.view.doneNote', 'Done:')}{' '}
                    <Text variant="footnote">{item.closeNote}</Text>
                  </Text>
                </View>
              ) : null}
              {/* The old group: the wait under Status shows in full, which the Paper row cuts at two lines. */}
              <View className="pt-6">
                <ListGroup>
                  <GroupRow
                    title={t('bots.items.field.status', 'Status')}
                    {...(item.status === 'waiting' && item.wait
                      ? { subtitle: item.wait.text, subtitleLines: 0 }
                      : {})}
                    accessory={
                      <View className="max-w-[180px] flex-row items-center gap-2">
                        <MobileBotItemStatusIcon status={item.status} live={isBotItemLive(item)} />
                        <Text tone="muted" className="shrink">
                          {botItemStatusName(item.status, t)}
                        </Text>
                      </View>
                    }
                    picker
                    disabled={!online || view.failed}
                    onPress={() => setSheet({ kind: 'status', item })}
                  />
                  {item.snoozedUntil !== null && isBotItemSnoozed(item, now) ? (
                    <GroupRow
                      title={t('bots.items.field.snoozed', 'Snoozed')}
                      accessory={
                        <Text tone="muted" className="shrink">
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
                  <GroupRow
                    title={t('bots.items.field.chat', 'Chat')}
                    accessory={
                      <View className="max-w-[180px] flex-row items-center gap-2">
                        <Icon icon={ChatIcon} size={16} color={colors.mutedForeground} />
                        <Text tone="muted" className="shrink" numberOfLines={1}>
                          {chatTitle}
                        </Text>
                      </View>
                    }
                    navigates
                    onPress={() => onOpenChat(item)}
                  />
                </ListGroup>
              </View>
              {item.doneMeans ? (
                <View className="mt-6 gap-0.5 rounded-lg bg-card px-4 py-3">
                  <Text variant="footnote" tone="muted">
                    {t('bots.items.field.doneMeans', 'Done means')}
                  </Text>
                  <Text>{item.doneMeans}</Text>
                </View>
              ) : null}
              {links.section}
              <View className="px-4 pt-6 pb-2">
                <Text variant="footnote" tone="muted" accessibilityRole="header" numberOfLines={1}>
                  {t('bots.items.view.activity', 'Activity')}
                </Text>
              </View>
              {view.hasEarlier ? (
                <View className="items-start pb-2">
                  <MobileBotTextButton
                    label={t('bots.items.view.showEarlier', 'Show earlier')}
                    onPress={view.loadEarlier}
                  />
                </View>
              ) : null}
              <ItemWaitChatOpener value={(chatId) => onOpenChat(item, chatId)}>
                <MobileBotItemActivity
                  viewer={bot}
                  item={item}
                  events={view.events}
                  botName={item.owner.name ?? bot.name}
                  attachments={{ client, onOpenFile }}
                  botAvatar={mobileBotAvatarSource(bot)}
                  pending={pending}
                  onReveal={jump.center}
                  sent={sent}
                  asking={askOpen}
                />
              </ItemWaitChatOpener>
            </ScrollView>
            {/* A soft edge over the comment box: activity scrolling under it reads as more below. */}
            <MobileEdgeFade edge="bottom" color={colors.popover} />
            <MobileNativeChatFloatingControls
              showJumpToTail={jump.tail.showJumpToTail}
              onJumpToTail={jump.jumpToTail}
            />
          </View>
          <View
            // As chat caps its card: the activity stays in view and a tall card scrolls inside.
            className={askShown ? 'max-h-[60%] min-h-0 shrink' : undefined}
            onLayout={(event) => onCommentBoxHeight(event.nativeEvent.layout.height)}
          >
            {/* The card's own inset is the chat's screen edge; the page already has one, so its edge
                meets the groups'. */}
            <View className={askShown ? '-mx-2 min-h-0 shrink' : 'hidden'}>{ask.card}</View>
            <MobileBotItemAskStrip prompt={ask.strip} />
            {/* Kept mounted under the card, so its draft and photos stay put. */}
            <View className={askShown ? 'hidden' : undefined}>
              <MobileBotItemCommentBox
                client={client}
                item={item}
                online={online && !view.failed}
                hostName={hostName}
                // While the card holds the answer, the box is a plain comment: one place to type the answer.
                question={
                  waitingLine && !replying && !askOpen
                    ? { ...waitingLine, asker: item.owner.name ?? bot.name }
                    : null
                }
                replyMark={replyMark}
                attachTo={
                  stagesImages
                    ? botItemAttachmentTarget(item.uid)
                    : takesImages && !item.chat.gone
                      ? item.chat.id
                      : null
                }
                hostId={hostId}
                bot={bot}
                fieldRef={commentField}
                onSend={fromBox}
                showToast={showToast}
              />
            </View>
          </View>
        </MenuHost>
      </View>
    </MobileNativeChatOpenFileContext>
  )
}
