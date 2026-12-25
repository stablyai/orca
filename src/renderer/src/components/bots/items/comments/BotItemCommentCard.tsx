// A comment in an item's Activity: one quiet surface for every author, with avatar, name and time, then
// the text as Markdown, its images and its file links. An agent's Needs you question is a comment too:
// its body and attachments, then its question footer (BotItemQuestionLines). A reply to a question quotes it, and leads back to it.
// Older plain comments clamp to 3 lines behind an Underlined Show more control; the latest bot comment shows whole. Asks always show whole:
// an open ask's context reads muted over the bold question and its reply rows, a Needs you tag by its name.
// Answered, a one-question ask folds to "Answered <question>", which opens the whole comment again;
// the owner's answer stays its own card.
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, CircleAlert, CornerDownRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../../../shared/bot-types'
import { botItemCommentImages, type BotItem } from '../../../../../../shared/bots/items/bot-items'
import { collectBotItemInlineImageMatches } from '../../../../../../shared/bots/bot-item-inline-images'
import { botItemCommentFiles } from '../../../../../../shared/bots/items/bot-item-comment-files'
import {
  createBotItemSendingCueHook,
  type BotItemPendingCommentNotice
} from '../../../../../../shared/bots/items/bot-item-pending-comment-row'
import { sliceAtCodeUnitLimit } from '../../../../../../shared/text/surrogate-safe-text-slice'
import { useNativeChatMessageTimeLabel } from '../../../native-chat/messages/rows/NativeChatMessageTimestamp'
import { NativeChatTextAttachmentScope } from '../../../native-chat/media/text/NativeChatTextAttachments'
import { useNativeChatStagedScopePaths } from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import {
  BotItemCommentImages,
  renderBotItemCommentMarkdownImage,
  useBotItemCommentImageGallery
} from './BotItemCommentImages'
import { BotItemCommentFiles } from './BotItemCommentFiles'
import { stripSentImagePromptMarkers } from '../../../../../../shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'
import { BotItemActivityCard, BotItemActorAvatar } from '../activity/BotItemActivityCard'
import { BotItemClampedText } from './BotItemClampedText'
import { BotItemMarkdown } from '../BotItemMarkdown'
import { BotItemBotNamesContext } from '../BotItemAssigneeMenu'
import type { BotItemActivityEntry } from '../../../../../../shared/bots/items/bot-item-activity'
import {
  botItemActorName,
  showsBotItemSenderHeader
} from '../../../../../../shared/bots/items/bot-item-actor-name'
import {
  botItemQuestionLine,
  botItemQuestionShape
} from '../../../../../../shared/bots/items/bot-item-ask'
import { botItemAnswerWords } from '../../../../../../shared/bots/items/bot-item-answer-lines'
import { BotItemQuestionLines } from '../questions/BotItemQuestionLines'
import { BOT_ITEM_COMMENT_ATTRIBUTE } from './bot-item-comment-reveal'
import { botItemCommentDraftScope } from './bot-item-comment-draft'
import { botItemHeldAnswersScope } from '../questions/bot-item-held-answers'
import type { BotItemQuickReplyActions } from '../questions/use-bot-item-question-steps'

export function NeedsYouTag(): React.JSX.Element {
  const t = useTranslate()
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-agent-question/12 px-2 py-px text-2xs font-semibold leading-4 text-agent-question-text">
      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-agent-question" />
      {t('bots.items.status.needsYou', 'Needs you')}
    </span>
  )
}

type CommentEntry = Pick<
  Extract<BotItemActivityEntry, { kind: 'comment' }>,
  'event' | 'replyTo' | 'answers' | 'byOrder' | 'ended' | 'beside'
> & { waiting?: boolean }

export function BotItemCommentCard({
  bot,
  item,
  entry,
  onJump,
  liveAskId,
  notice,
  offline = false,
  onRetry,
  onDiscard,
  quickReplies,
  latest = false,
  grows = false
}: {
  bot: Bot
  item: BotItem
  entry: CommentEntry
  /** Scrolls to and focuses another comment, by its event id. */
  onJump?: (eventId: string) => void
  /** The ask the item waits on now, which a replaced ask leads to. */
  liveAskId?: string | null
  notice?: BotItemPendingCommentNotice | null
  offline?: boolean
  onRetry?: () => void
  onDiscard?: () => void
  /** On the question the item waits on, until the owner replies. */
  quickReplies?: BotItemQuickReplyActions
  /** The newest bot comment in the Activity: shows in full without clamping. */
  latest?: boolean
  /** The answer a waiting card stood in for. */
  grows?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { event, replyTo } = entry
  const waiting = entry.waiting === true
  const [unfolded, setUnfolded] = useState(false)
  const images = useMemo(() => botItemCommentImages(event.data), [event.data])
  const shape = botItemQuestionShape(event.data)
  const total = shape.decisions.length
  const sent = quickReplies?.sent?.get(event.id)
  // Per line, its answer: a comment's, or a send's on its way.
  const lineWords = shape.decisions.map((_, index) => {
    const answer = entry.answers?.[index]
    return answer ? botItemAnswerWords(shape, index, answer.data) : (sent?.[index] ?? null)
  })
  const answeredCount = lineWords.filter(Boolean).length
  // Answered by comments the host has: a failed send's picks still show on their lines, but aren't these.
  const postedCount = shape.decisions.filter((_, index) => entry.answers?.[index]).length
  const steps = quickReplies?.steps?.askId === event.id ? quickReplies.steps : null
  // Answered: one question once it has its answer; several once Send posted (or they all have one).
  const done =
    total === 1
      ? lineWords[0] !== null
      : total > 1 &&
        (waiting
          ? // A send that failed keeps its lines closed but isn't sent: its Retry is in the Activity.
            steps !== null && steps.lines.length === 0 && (steps.sending || postedCount === total)
          : answeredCount === total || (entry.ended === 'skipped' && answeredCount > 0))
  const folded = done && !unfolded
  const body = useRef<HTMLDivElement | null>(null)
  const summary = useRef<HTMLButtonElement | null>(null)
  const article = useRef<HTMLDivElement | null>(null)
  // Folding hides what had focus (Send, a reply row, Other…): focus goes to the summary instead, so
  // the pane's keys keep working. A send that fails unfolds it again: focus goes to the card.
  const wasFolded = useRef(folded)
  useLayoutEffect(() => {
    const active = document.activeElement
    // Only when it folds here: a card already folded as the item opens never takes focus.
    if (
      folded &&
      !wasFolded.current &&
      (active === document.body || (active && body.current?.contains(active)))
    ) {
      summary.current?.focus({ preventScroll: true })
    } else if (!folded && wasFolded.current && active === document.body) {
      article.current?.focus({ preventScroll: true })
    }
    wasFolded.current = folded
  }, [folded])
  // The open ask with reply rows: its context reads muted over them.
  const rows = waiting && quickReplies !== undefined && !done && (total === 1 || steps !== null)
  // Its images show after the words, so the [Image #N] its send wrote go, as in chat's sent messages.
  // Its files show as links after them, so their `@path`s go from the words.
  const { words } = botItemCommentFiles(
    stripSentImagePromptMarkers(entry.beside ?? shape.body, images.length)
  )
  const { files } = botItemCommentFiles(typeof event.data.text === 'string' ? event.data.text : '')
  const stagedScope = notice ? botItemCommentDraftScope(bot, item.uid) : undefined
  const stagedPaths = useNativeChatStagedScopePaths(stagedScope)
  const inlineMatches = useMemo(
    () => collectBotItemInlineImageMatches(words, images, stagedPaths),
    [images, stagedPaths, words]
  )
  const imageGallery = useBotItemCommentImageGallery(
    inlineMatches.galleryImages,
    stagedScope,
    !folded
  )
  const renderClampedImage = useCallback(
    (imageProps: { src?: string; alt?: string }, collapsed: boolean) =>
      renderBotItemCommentMarkdownImage({
        ...imageProps,
        images,
        gallery: imageGallery.handle,
        stagedPaths,
        collapsed: folded || collapsed
      }),
    [folded, imageGallery.handle, images, stagedPaths]
  )
  const renderExpandedImage = useCallback(
    (imageProps: { src?: string; alt?: string }) =>
      renderBotItemCommentMarkdownImage({
        ...imageProps,
        images,
        gallery: imageGallery.handle,
        stagedPaths,
        collapsed: folded
      }),
    [folded, imageGallery.handle, images, stagedPaths]
  )
  const viewerAccountId = useAppStoreKey(
    'orcaProfileAuthStatus',
    (orcaProfileAuthStatus) => orcaProfileAuthStatus?.cloud?.userId
  )
  const showSender = showsBotItemSenderHeader(event.actor)
  const botNames = useContext(BotItemBotNamesContext)
  // After a handover the first agent is no longer the owner, but its name is still known.
  const otherBotName =
    event.actor.kind === 'bot' && event.actor.botId !== item.owner.botId
      ? botNames.get(event.actor.botId)
      : undefined
  const name = showSender
    ? (otherBotName ?? botItemActorName(event, item, t, bot, viewerAccountId))
    : undefined
  const fullTime = useNativeChatMessageTimeLabel(event.at)
  const jump =
    'rounded-sm outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/50'
  return (
    <BotItemActivityCard
      ref={article}
      avatar={
        showSender && name !== undefined ? (
          <BotItemActorAvatar bot={bot} actor={event.actor} name={name} />
        ) : undefined
      }
      name={name}
      at={event.at}
      grows={grows}
      tag={waiting ? <NeedsYouTag /> : null}
      quiet={done || !showSender}
      {...{ [BOT_ITEM_COMMENT_ATTRIBUTE]: event.id }}
      tabIndex={-1}
      role="article"
      aria-label={
        showSender && name !== undefined
          ? t('bots.items.activity.commentLabel', '{{name}}, {{time}}', {
              name,
              time: fullTime ?? ''
            })
          : (fullTime ?? undefined)
      }
      // Shown from "Replying to": a full ring and tint, easing out as it ends.
      className="data-[flash=on]:bg-foreground/8 data-[flash=on]:ring-2 data-[flash=on]:ring-ring data-[flash=fading]:transition-[box-shadow,background-color] data-[flash=fading]:duration-600 dark:data-[flash=on]:bg-foreground/8"
    >
      {replyTo ? (
        <button
          type="button"
          className={cn(
            'mb-0.5 flex max-w-full min-w-0 items-center gap-1 text-xs text-muted-foreground',
            jump
          )}
          aria-label={t(
            'bots.items.activity.replyingTo',
            'Replying to: {{question}}. Go to the question',
            {
              question: sliceAtCodeUnitLimit(replyTo.text, 80)
            }
          )}
          disabled={!onJump}
          onClick={() => onJump?.(replyTo.eventId)}
        >
          <CornerDownRight className="size-3 shrink-0" />
          <span className="min-w-0 truncate">{replyTo.text}</span>
        </button>
      ) : null}
      {folded ? (
        <button
          type="button"
          aria-expanded={false}
          title={total === 1 ? `${shape.decisions[0]!.question}: ${lineWords[0]}` : undefined}
          className="-mx-1 flex w-[calc(100%+var(--spacing)*2)] min-w-0 items-center gap-1 rounded-sm px-1 text-left text-[13px] leading-[19px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
          ref={summary}
          onClick={() => {
            setUnfolded(true)
            // The summary goes; focus stays in the pane, on the card it opened.
            article.current?.focus({ preventScroll: true })
          }}
        >
          {total === 1 ? (
            <>
              <span className="shrink-0">{t('bots.items.ask.answered', 'Answered')}</span>
              <span className="min-w-0 truncate font-medium text-foreground">
                {botItemQuestionLine(shape.decisions[0]!.question)}
              </span>
            </>
          ) : (
            <span className="min-w-0 truncate">
              {t('bots.items.ask.answeredCount', '{{count}} of {{total}} answered', {
                count: answeredCount,
                total
              })}
            </span>
          )}
          <ChevronRight className="size-3.5 shrink-0" />
        </button>
      ) : null}
      <div ref={body} className={folded ? 'hidden' : undefined}>
        {words.trim() ? (
          total === 0 && !waiting && !latest ? (
            <BotItemClampedText
              text={words}
              clampClassName="max-h-[57px]"
              variant="underlined"
              hasDeferredInlineImages={
                inlineMatches.hasInlineImages || inlineMatches.hasRemoteImages
              }
              renderImage={renderClampedImage}
            />
          ) : (
            <BotItemMarkdown
              text={words}
              renderImage={renderExpandedImage}
              className={rows ? 'text-muted-foreground [&_*]:text-muted-foreground' : undefined}
            />
          )
        ) : null}
        {!folded ? (
          <BotItemCommentImages
            images={inlineMatches.unreferencedImages}
            stagedScope={stagedScope}
            gallery={imageGallery.handle}
          />
        ) : null}
        {!folded ? imageGallery.viewerElement : null}
        {notice ? (
          <NativeChatTextAttachmentScope
            enabled
            draftScopeKey={botItemCommentDraftScope(bot, item.uid)}
          >
            <BotItemCommentFiles
              paths={files}
              stagedScope={botItemCommentDraftScope(bot, item.uid)}
            />
          </NativeChatTextAttachmentScope>
        ) : (
          <BotItemCommentFiles paths={files} />
        )}
        {shape.decisions.length > 0 ? (
          <BotItemQuestionLines
            shape={shape}
            askId={event.id}
            heldScope={
              shape.decisions.length > 1
                ? botItemHeldAnswersScope(bot, item.uid, event.id)
                : undefined
            }
            boxScope={
              shape.decisions.length > 1 ? botItemCommentDraftScope(bot, item.uid) : undefined
            }
            waiting={waiting}
            answers={entry.answers}
            byOrder={entry.byOrder}
            ended={entry.ended}
            onShowLive={
              onJump && liveAskId && liveAskId !== event.id ? () => onJump(liveAskId) : undefined
            }
            actions={quickReplies}
          />
        ) : null}
        {notice?.kind === 'uploading' ? (
          <div
            role="status"
            className="mt-1.5 flex items-center gap-2 text-xs text-muted-foreground"
          >
            <span>
              {t(
                'components.native-chat.composer.waitingForUpload',
                'Waiting for upload to finish…'
              )}
            </span>
            <button
              type="button"
              disabled={offline}
              className="hover:underline disabled:pointer-events-none disabled:opacity-50"
              onClick={onDiscard}
            >
              {t('bots.items.activity.discard', 'Discard')}
            </button>
          </div>
        ) : null}
        {notice?.kind === 'sending' ? (
          <SendingNote key={notice.showAt} showAt={notice.showAt} />
        ) : null}
        {notice?.kind === 'failure' ? (
          // Desktop post never marks delivery ambiguous, so every failure here can be retried.
          <div className="mt-2 space-y-1.5 text-xs">
            <div role="alert" className="flex items-start gap-1.5 [overflow-wrap:anywhere]">
              <CircleAlert aria-hidden className="mt-px size-3.5 shrink-0 text-destructive" />
              {notice.uploadFailureReason === 'stalled'
                ? t(
                    'components.native-chat.composer.uploadStalled',
                    'Upload stalled — check your connection and retry'
                  )
                : notice.uploadFailed
                  ? t('components.native-chat.composer.uploadFailed', 'Upload failed')
                  : t('bots.items.activity.notSent', 'Not sent.')}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={offline}
                onClick={onRetry}
              >
                {t('bots.items.activity.retry', 'Retry')}
              </Button>
              <Button
                type="button"
                variant="ghost-muted"
                size="xs"
                disabled={offline}
                onClick={onDiscard}
              >
                {t('bots.items.activity.discard', 'Discard')}
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </BotItemActivityCard>
  )
}

const useBotItemSendingCue = createBotItemSendingCueHook({ useEffect, useState })

function SendingNote({ showAt }: { showAt: number }): React.JSX.Element | null {
  const t = useTranslate()
  return useBotItemSendingCue(showAt) ? (
    <p role="status" className="mt-1.5 text-xs text-muted-foreground">
      {t('bots.items.ask.sending', 'Sending…')}
    </p>
  ) : null
}
