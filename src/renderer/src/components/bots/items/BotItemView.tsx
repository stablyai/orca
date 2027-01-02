// One item, in the list's place: a frozen header (title, status, links), then the description
// (clamped), chat, done means and activity scrolling under it, and a comment box that wakes its chat.
// BotItemPane holds it under the back row and sends typing from anywhere in it to the comment box.
// The comment box always stays at the bottom: a reply to the agent's question is a comment, typed there
// or picked from the question's quick replies.
import { startTransition, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { useTranslate } from '@/i18n/use-translate'
import { useBotItemViewFileContext, useBotItemWebLinkSource } from './links/bot-item-link-context'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import type { Bot } from '#shared/bot-types'
import type { BotItem } from '#shared/bots/items/bot-items'
import { botItemEarlyQuestion } from '#shared/bots/items/bot-item-question-view'
import { useBotItemQuestionSteps } from './questions/use-bot-item-question-steps'
import { botItemOtherDraftsScope } from './questions/bot-item-other-drafts'
import type { BotItemHeldAnswer } from '#shared/bots/items/bot-item-held-answers'
import '../../native-chat/appearance/native-chat-appearance.css'
import { NativeChatJumpToLatest } from '../../native-chat/viewport/scroll/NativeChatJumpToLatest'
import { NativeChatPaneFileDropSurface } from '../../native-chat/attachments/intake/NativeChatPaneFileDropSurface'
import {
  NativeChatMarkdownImageOwnerContext,
  type NativeChatMarkdownImageOwner
} from '../../native-chat/media/images/native-chat-markdown-image-owner'
import { NativeChatTextAttachmentScope } from '../../native-chat/media/text/NativeChatTextAttachments'
import { botErrorMessage } from '../core/bot-presentation'
import { useBotTranscriptFollow } from '../chats/use-bot-transcript-follow'
import { LinkActionPopover } from '@/components/link-actions/LinkActionPopover'
import { NativeChatFileLinkExistenceContext } from '../../native-chat/links/actions/native-chat-file-link-existence'
import {
  NativeChatLinkActionRequestContext,
  NativeChatLinkClickContext
} from '../../native-chat/links/actions/native-chat-link-click-context'
import { NativeChatLinkPeekProvider } from '../../native-chat/links/previews/native-chat-link-peek-context'
import { BotItemActivityList } from './activity/BotItemActivityList'
import { useBotItemStatusNotes } from './status/BotItemStatusNoteDialog'
import { BotItemClampedText } from './comments/BotItemClampedText'
import { BotItemCommentBox, type BotItemCommentBoxHandle } from './comments/BotItemCommentBox'
import { NativeChatSelectionQuote } from '../../native-chat/selection-quotes/NativeChatSelectionQuote'
import {
  useBotItemQuestionReveal,
  useScrollToInitialBotItemQuestion
} from './comments/bot-item-comment-reveal'
import { BotItemHeader } from './BotItemHeader'
import { setBotItemsStatus } from './list/use-bot-items'
import { useBotItemSnoozing } from './status/BotItemSnooze'
import { useBotItemView, type BotItemViewRead } from './use-bot-item-view'
import { useBotItemColdRestoreOutcome, type BotItemRestoreResult } from './bot-item-cold-restore'
import { useBotItemCommentAttachments } from './comments/use-bot-item-comment-attachments'
import { useBotItemPendingComments } from './comments/use-bot-item-pending-comments'
import { BotItemReadFailed } from './BotItemReadFailed'
import { BotItemNavRow } from './BotItemStepper'
import { BotItemActivityLoading, BotItemLoading, BotItemUnread } from './BotItemLoading'
import { BotItemCloseNote } from './status/BotItemCloseNote'
import {
  BotItemAssigneeRow,
  BotItemBotNamesContext,
  useBotItemHostOwnership,
  useFollowReassignedItem
} from './BotItemAssigneeMenu'
import { BotItemChatLink } from './links/BotItemChatLink'
import { botItemChatTarget } from './opening/bot-item-chat-target'
import { useBotItemLinkHost } from './links/bot-item-link-opened'
import { useBotItemOffline } from './bot-item-offline-context'
import { BOT_ITEM_GUTTER as GUTTER } from './bot-item-gutter'

type BotItemViewChrome = {
  /** Whether the item should take focus as it shows (nothing else in the pane holds it). */
  takeFocus?: () => boolean
  /** Where the comment box's handle goes, for the pane's type-to-focus. */
  commentRef?: React.RefObject<BotItemCommentBoxHandle | null>
  /** The previous / next arrows, for the comment box's tool row. */
  nav?: React.ReactNode
}

export function BotItemView(
  p: BotItemViewChrome & {
    bot: Bot
    uid: string
    listed?: BotItem
    /** Called once, when the item first shows. */
    onShown?: (item: BotItem) => void
    /** Called with the item as of its newest activity shown. */
    onRead?: (item: BotItem) => void
    onLoading?: () => (() => void) | undefined
    onGone?: (uid: string) => void
    onColdRestoreOutcome?: (result: BotItemRestoreResult) => void
  }
): React.JSX.Element {
  const { bot, uid, listed, takeFocus, commentRef, nav, onShown, onRead, onLoading } = p
  const raw = useBotItemView(bot, uid, listed)
  const view = useBotItemColdRestoreOutcome(bot.hostId, uid, raw, p.onGone, p.onColdRestoreOutcome)
  const { deleted, item } = view
  useFollowReassignedItem(bot, item?.owner.botId, uid)
  // Once per mount (the view is keyed by item), and once under a replayed effect too.
  const told = useRef(false)
  useEffect(() => {
    if (item && !told.current) {
      told.current = true
      onShown?.(item)
    }
    return !item && !view.failed && !deleted ? onLoading?.() : undefined
  }, [item, onShown, view.failed, deleted, onLoading])
  if (!item) {
    return (
      <BotItemUnread takeFocus={takeFocus} failed={view.failed} deleted={deleted} nav={nav}>
        {deleted ? <BotItemDeletedNotice /> : null}
        {view.failed ? <BotItemReadFailed part="item" onRetry={view.retry} /> : null}
        {!view.failed && !deleted ? <BotItemLoading /> : null}
      </BotItemUnread>
    )
  }
  return (
    <BotItemBody
      bot={bot}
      view={view}
      item={item}
      notice={deleted ? <BotItemDeletedNotice /> : null}
      deleted={deleted}
      takeFocus={takeFocus}
      commentRef={commentRef}
      nav={nav}
      onRead={onRead}
    />
  )
}

export function BotItemDeletedNotice(): React.JSX.Element {
  const t = useTranslate()
  return (
    <p role="status" className="px-2 py-1.5 text-xs text-muted-foreground">
      {t('bots.items.view.deleted', 'This item was deleted.')}
    </p>
  )
}

function useBotItemReadMark(
  item: BotItem,
  view: Pick<BotItemViewRead, 'refreshed' | 'failed'>,
  activityShown: boolean,
  hasOpenQuestion: boolean,
  showJump: boolean,
  readerAtEnd: () => boolean,
  onRead?: (item: BotItem) => void
): void {
  const initialOpenSettledRef = useRef(false)
  useEffect(() => {
    if (!onRead || !activityShown) {
      return
    }
    const initialOpen = (view.refreshed || view.failed) && !initialOpenSettledRef.current
    if (initialOpen) {
      initialOpenSettledRef.current = true
    }
    if ((!showJump && readerAtEnd()) || (initialOpen && hasOpenQuestion)) {
      onRead(item)
    }
  }, [
    item,
    activityShown,
    view.refreshed,
    view.failed,
    hasOpenQuestion,
    showJump,
    readerAtEnd,
    onRead
  ])
}

/** The open item, from a read the caller owns. */
export function BotItemBody(
  p: BotItemViewChrome & {
    bot: Bot
    view: BotItemViewRead
    item: BotItem
    notice?: React.ReactNode
    /** Gone from the host: shown as last read, with no status or comment. */
    deleted?: boolean
    onRead?: (item: BotItem) => void
  }
): React.JSX.Element {
  const { bot: viewBot, view, item, notice, deleted = false, takeFocus, commentRef, nav } = p
  const { onRead } = p
  const t = useTranslate()
  const offline = useBotItemOffline()
  const { botNames, owningBot: bot } = useBotItemHostOwnership(viewBot, item.owner.botId)
  const snoozing = useBotItemSnoozing(bot)
  const pane = useRef<HTMLDivElement | null>(null)
  const ownComment = useRef<BotItemCommentBoxHandle | null>(null)
  const comment = commentRef ?? ownComment
  // Shown on open or a step: typing then reaches the comment box without a click. Deleted, its comment box
  // goes, and focus it held comes here.
  useEffect(
    () => void (takeFocus?.() && pane.current?.focus({ preventScroll: true })),
    [takeFocus, deleted]
  )
  const chat = botItemChatTarget(bot, item)
  const chatTitle = chat.isHome
    ? t('bots.items.homeChat', 'Home Chat')
    : (item.chat.title ?? t('bots.items.chatFallback', 'Chat'))
  const notes = useBotItemStatusNotes(
    (_items, to, note) =>
      void setBotItemsStatus(bot, [item.uid], to, note).catch((error: unknown) =>
        toast.error(botErrorMessage(error))
      )
  )
  const fileContext = useBotItemViewFileContext(bot)
  const resolveWebLinkSource = useBotItemWebLinkSource(bot.hostId)
  const runtimeContext = fileContext?.runtimeContext
  const attachTo = useMemo(() => {
    const worktreeId = runtimeContext?.worktreeId
    return worktreeId
      ? { worktreeId, runtimeEnvironmentId: runtimeTargetEnvironmentId(runtimeContext.target) }
      : null
  }, [runtimeContext])
  const { session: attachSession } = useBotItemCommentAttachments(viewBot, item, attachTo)
  const pending = useBotItemPendingComments(
    viewBot,
    item.uid,
    view.events,
    attachSession && { ...attachSession, worktreeId: attachTo?.worktreeId }
  )
  const [activityMounted, setActivityMounted] = useState(false)
  // Queue one interruptible mount so store updates cannot keep Activity waiting in a new lane.
  useEffect(() => void startTransition(() => setActivityMounted(true)), [])
  const activityShown = view.eventsRead && activityMounted
  const activityFailed = view.failed && !view.eventsRead
  const activityReading = !activityShown && !activityFailed && !deleted
  // Until then its open question shows alone, from the item itself: its list row holds it whole.
  const early = activityReading && !view.failed ? botItemEarlyQuestion(item) : null
  // With no question, the skeleton takes only the room left in the pane, so it never makes the page scroll.
  const activityLoading = activityReading && !early
  const follow = useBotTranscriptFollow({
    itemCount: view.events.length + pending.shown.length,
    isWorking: false,
    isVisible: true,
    preserveReaderOnViewportResize: true,
    // The rest landing above the question is placed by the scroll to it; the anchor would move it twice.
    disableReaderAnchor: early !== null
  })
  const { scrollRef, contentRef, scrollerProps, showJump, jumpToLatest, leaveEnd, readerAtEnd } =
    follow
  // From the comment box or a quick reply: shown at once, then sent to the host.
  const sendLatest = useLatestHandler(((text, paths = [], ...rest) => {
    pending.send(text, paths, view.events.at(-1)?.id ?? item.lastEventId, ...rest)
    jumpToLatest()
  }) satisfies Parameters<typeof useBotItemQuestionSteps>[3])
  const fileLinkContext = fileContext?.fileLinkContext ?? null
  const imageOwner = useMemo(
    (): NativeChatMarkdownImageOwner => ({
      fileLinkContext,
      runtimeContext: runtimeContext ?? null,
      isVisible: true
    }),
    [fileLinkContext, runtimeContext]
  )
  const events = early ?? view.events
  // `waitingLine`: the question the comment box names, until a reply is on its way.
  const { steps, sent, quick, fromBox, answerNone, answerWaiting, waitingLine, replyMark } =
    useBotItemQuestionSteps(viewBot, item, events, sendLatest, pending.shown, view.eventsRead)
  const quickReplies = useMemo(
    () =>
      deleted
        ? undefined
        : {
            send: quick,
            sendDisabled: offline,
            edit: (text: string) => {
              answerWaiting()
              comment.current?.fill(text)
            },
            restore: (answer: BotItemHeldAnswer, plain?: boolean) => {
              // A comment of its own answers no line, whatever the box names next.
              ;(plain ? answerNone : answerWaiting)()
              return comment.current?.restore(answer, plain) ?? false
            },
            type: (words?: string) => {
              answerWaiting()
              comment.current?.answer(words)
            },
            steps,
            sent,
            // The bot the steps and sends key by, not the card's owning bot, for a reassigned item.
            otherDraftsScope: (askId: string) => botItemOtherDraftsScope(viewBot, item.uid, askId)
          },
    [deleted, comment, quick, offline, answerNone, answerWaiting, steps, sent, viewBot, item.uid]
  )
  const questionId = item.waitingAsk ?? item.question?.eventId
  const headerRef = useScrollToInitialBotItemQuestion(
    scrollRef,
    questionId,
    view,
    activityMounted,
    follow.scrollMessageToTop
  )
  useBotItemReadMark(
    item,
    view,
    activityShown,
    questionId !== undefined,
    showJump,
    readerAtEnd,
    onRead
  )
  const questionReveal = useBotItemQuestionReveal(scrollRef, follow.scrollMessageToTop)
  const waitingOn = waitingLine ? { ...waitingLine, asker: item.owner.name ?? bot.name } : null
  const links = useBotItemLinkHost(fileLinkContext, pane, resolveWebLinkSource)
  return (
    <div
      ref={pane}
      // Clicking the item's text focuses the pane, so typing after it still reaches the box.
      tabIndex={-1}
      data-bot-item-focus-home=""
      className="flex min-h-0 flex-1 flex-col outline-none"
      {...links.paneProps}
    >
      {notice}
      {/* Any other failed re-read stays quiet: the item is still up, and the next change reads it again. */}
      {view.failed && view.forbidden && view.eventsRead ? (
        <BotItemReadFailed part="item" onRetry={view.retry} />
      ) : null}
      {/* Pasted-text and file pills open their preview from the bot's host; files drop anywhere here. */}
      <NativeChatMarkdownImageOwnerContext value={imageOwner}>
        <NativeChatTextAttachmentScope enabled>
          {/* A size container: the comment box caps its height to a share of this pane's (`cqh`). */}
          <NativeChatPaneFileDropSurface className="flex min-h-0 flex-1 flex-col [container-type:size]">
            {/* Links in the text and the header chips find their repo from the bot's folder on its own host. */}
            <NativeChatLinkPeekProvider
              fileLinkContext={fileContext?.fileLinkContext ?? null}
              hostId={bot.hostId}
            >
              <NativeChatFileLinkExistenceContext value={fileContext?.existence ?? null}>
                <NativeChatLinkClickContext value={links.onLinkClick}>
                  <NativeChatLinkActionRequestContext value={links.linkActionHost}>
                    <div className="relative flex min-h-0 flex-1 flex-col">
                      <div
                        ref={scrollRef}
                        {...scrollerProps}
                        data-bot-item-scroll={deleted ? '' : 'comment-box'}
                        onWheel={(event) =>
                          !headerRef.current?.querySelector('[data-bot-item-title]:active') &&
                          scrollerProps.onWheel?.(event)
                        }
                        // Chromium's selection autoscroll jumps to the top while the sticky title is dragged over.
                        className={cn(
                          'scrollbar-sleek min-h-0 flex-1 overflow-y-auto scroll-pb-[var(--native-chat-dock-fade)] [overflow-anchor:none] has-[[data-bot-item-title]:active]:overflow-y-hidden has-[[data-bot-item-title]:active]:[scrollbar-gutter:stable]',
                          activityLoading && 'flex flex-col'
                        )}
                      >
                        <BotItemHeader
                          bot={bot}
                          item={item}
                          chatTitle={chatTitle}
                          deleted={deleted}
                          onStatus={(to) => notes.move([item], to)}
                          snoozing={snoozing}
                          headerRef={headerRef}
                        />
                        <div
                          ref={contentRef}
                          className={cn(
                            'flex flex-col gap-4 pt-2',
                            GUTTER,
                            activityLoading && 'min-h-0 flex-1'
                          )}
                        >
                          {item.description ? (
                            <BotItemClampedText
                              text={item.description}
                              clampClassName="max-h-[57px]"
                              // Opening the description above the Activity must not follow it to the end.
                              onToggle={leaveEnd}
                            />
                          ) : null}
                          {item.status === 'canceled' || item.status === 'done' ? (
                            <BotItemCloseNote item={item} />
                          ) : null}
                          <fieldset disabled={offline} className="contents">
                            <dl className="grid grid-cols-[minmax(84px,min-content)_minmax(0,1fr)] items-start gap-x-2 gap-y-1 text-xs @max-[284px]:grid-cols-[minmax(72px,min-content)_minmax(0,1fr)]">
                              <BotItemAssigneeRow bot={bot} item={item} disabled={deleted} />
                              <dt className="leading-6 text-muted-foreground">
                                {t('bots.items.field.chat', 'Chat')}
                              </dt>
                              <dd className="flex h-6 items-center">
                                <BotItemChatLink
                                  bot={bot}
                                  item={item}
                                  chat={chat}
                                  title={chatTitle}
                                />
                              </dd>
                              {item.doneMeans ? (
                                <>
                                  <dt className="leading-[18px] text-muted-foreground">
                                    {t('bots.items.field.doneMeans', 'Done means')}
                                  </dt>
                                  <dd className="leading-[18px] text-foreground [overflow-wrap:anywhere]">
                                    {item.doneMeans}
                                  </dd>
                                </>
                              ) : null}
                            </dl>
                          </fieldset>
                          <section
                            className={cn('pb-6', activityLoading && 'min-h-0 overflow-clip')}
                          >
                            <h3 className="mb-1.5 text-xs text-muted-foreground">
                              {t('bots.items.view.activity', 'Activity')}
                            </h3>
                            {view.hasEarlier && view.earlierFailed ? (
                              <BotItemReadFailed part="earlier" onRetry={view.loadEarlier} />
                            ) : view.hasEarlier ? (
                              <Button
                                variant="ghost"
                                size="xs"
                                disabled={offline}
                                onClick={view.loadEarlier}
                              >
                                {t('bots.items.view.showEarlier', 'Show earlier')}
                              </Button>
                            ) : null}
                            {/* From the list's row, the Activity shows once read: never a false "No comments". */}
                            {activityReading ? <BotItemActivityLoading /> : null}
                            {activityShown || early ? (
                              <BotItemBotNamesContext value={botNames}>
                                <BotItemActivityList
                                  bot={bot}
                                  item={early ? { ...item, links: [] } : item}
                                  events={events}
                                  early={early !== null}
                                  pending={pending}
                                  quickReplies={quickReplies}
                                  onWindowDrawn={follow.repinIfFollowing}
                                />
                              </BotItemBotNamesContext>
                            ) : activityFailed ? (
                              <BotItemReadFailed part="activity" onRetry={view.retry} />
                            ) : null}
                          </section>
                        </div>
                      </div>
                      <NativeChatJumpToLatest visible={showJump} onJump={jumpToLatest} />
                    </div>
                  </NativeChatLinkActionRequestContext>
                </NativeChatLinkClickContext>
              </NativeChatFileLinkExistenceContext>
            </NativeChatLinkPeekProvider>
            <LinkActionPopover
              request={links.linkActionRequest}
              onClose={links.closeLinkActions}
              onOpenSettings={links.onOpenSettings}
            />
            <NativeChatSelectionQuote rootRef={pane} composerRef={comment} enabled={!deleted} />
            {deleted ? (
              nav && <BotItemNavRow nav={nav} />
            ) : (
              <BotItemCommentBox
                ref={comment}
                bot={viewBot}
                item={item}
                attachTo={attachTo}
                nav={nav}
                question={waitingOn}
                replyMark={replyMark}
                onShowQuestion={questionReveal.show}
                onHeld={questionReveal.held}
                onSend={fromBox}
              />
            )}
          </NativeChatPaneFileDropSurface>
        </NativeChatTextAttachmentScope>
      </NativeChatMarkdownImageOwnerContext>
      {notes.dialog}
      {snoozing.dialog}
    </div>
  )
}
