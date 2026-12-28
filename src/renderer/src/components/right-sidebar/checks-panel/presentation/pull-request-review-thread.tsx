import { useRef, useState } from 'react'
import { Check, ChevronRight, LoaderCircle, MessageSquare } from 'lucide-react'
import { GitHubUserAvatar } from '@/components/github/github-user-avatar'
import { HiddenCommentFold } from '@/components/github/HiddenCommentFold'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { basename } from '@/lib/path'
import { getPRCommentGroupActionState } from '@/lib/source-control/review/comments/pr-comment-action-state'
import {
  discardBlankReviewTexts,
  useHasUnsentReviewText
} from '@/lib/source-control/review/comments/use-unsent-review-text'
import { isReviewThreadResolutionInFlight } from '@/store/github/review-threads/review-thread-resolution-in-flight'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { PRCommentGroup } from '#shared/source-control/review-comments/pr-comment-groups'
import type { PRCommentsListProps } from '../comments/use-comments-list-state'
import {
  PullRequestReviewComment,
  type ReviewCommentContext,
  type ReviewCommentQueue
} from './pull-request-review-comment'
import { ReviewCommentError, ReviewTextBox } from './pull-request-review-text-box'

/** One review thread or comment, as a card. A resolved one is a single line until it is clicked. */
export function PullRequestReviewThread({
  group,
  queue,
  viewer,
  imageUploadAddress,
  replyDisabledReason,
  onReply,
  onResolve,
  ...context
}: ReviewCommentContext &
  Pick<PRCommentsListProps, 'imageUploadAddress' | 'onReply' | 'onResolve'> & {
    group: PRCommentGroup
    queue?: ReviewCommentQueue
    /** The signed-in account, whose picture leads the reply box. */
    viewer?: { login: string; avatarUrl?: string }
    /** Set when replies can't be sent; the box and the menu say why. */
    replyDisabledReason?: string
  }): React.JSX.Element {
  const t = useTranslate()
  const comments = group.kind === 'thread' ? [group.root, ...group.replies] : [group.comment]
  const root = comments[0]
  const state = getPRCommentGroupActionState(group)
  const resolved = state === 'resolved'
  const { threadId } = root
  const inFlight = useAppStoreKey('reviewThreadResolutionsInFlight', (threads) =>
    Boolean(
      threadId &&
      isReviewThreadResolutionInFlight({ reviewThreadResolutionsInFlight: threads }, threadId)
    )
  )
  const [resolving, setResolving] = useState(false)
  const [resolveFailed, setResolveFailed] = useState(false)
  const [opened, setOpened] = useState(false)
  const [replying, setReplying] = useState(false)
  const foldRef = useRef<HTMLButtonElement>(null)
  const replyRef = useRef<HTMLTextAreaElement>(null)
  const replyKey = `${context.reviewKey}::reply:${root.id}`
  const hasUnsentReply = useHasUnsentReviewText(replyKey)
  const busy = resolving || inFlight
  const isThread = group.kind === 'thread'

  const toggleResolved = async (): Promise<void> => {
    if (!threadId || !onResolve || busy) {
      return
    }
    setResolveFailed(false)
    setResolving(true)
    if (!resolved) {
      setOpened(false)
    }
    const done = await Promise.resolve(onResolve(threadId, !resolved)).catch(() => false)
    setResolving(false)
    if (!done) {
      setResolveFailed(true)
    } else if (document.activeElement === document.body) {
      // Folding removed the button that had focus.
      foldRef.current?.focus()
    }
  }
  const startReply = (): void => {
    discardBlankReviewTexts(`${context.reviewKey}::reply:`)
    setReplying(true)
    // A box that is already open; a new one takes the focus as it mounts.
    replyRef.current?.focus()
  }
  const spinner = <LoaderCircle className="size-3.5 shrink-0 animate-spin" />
  const count = comments.length
  const countLabel =
    count === 1
      ? t('components.native-chat.githubPeek.oneComment', '1 comment')
      : t('components.native-chat.githubPeek.comments', '{{count}} comments', { count })
  const showReply = Boolean(onReply && (isThread || replying || hasUnsentReply))
  const showResolve = Boolean(threadId && onResolve && state !== 'conversation')

  return (
    <HiddenCommentFold
      hiddenReason={root.hiddenReason}
      author={root.author}
      defaultOpen={queue?.queued}
    >
      <article
        className={cn(
          '@container/card min-w-0 rounded-lg border border-border bg-secondary text-foreground shadow-xs dark:bg-card',
          queue?.queued && 'ring-1 ring-ring/50'
        )}
      >
        {resolved ? (
          <button
            ref={foldRef}
            type="button"
            title={root.path}
            aria-expanded={opened}
            className="flex h-10 w-full cursor-pointer items-center gap-2 rounded-lg px-3 text-[13px] whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
            onClick={() => setOpened(!opened)}
          >
            <ChevronRight className={cn('size-3.5 shrink-0', opened && 'rotate-90')} />
            <span
              className={cn('min-w-0 flex-1 truncate text-left', root.path && 'font-mono text-xs')}
            >
              {root.path ? basename(root.path) : root.author}
            </span>
            <span role="img" aria-label={countLabel} className="flex shrink-0 items-center gap-1">
              <MessageSquare className="size-3.5 @min-[410px]/card:hidden" />
              <span className="@min-[410px]/card:hidden">{count}</span>
              <span className="hidden @min-[410px]/card:inline">{countLabel}</span>
            </span>
            <span className="flex shrink-0 items-center gap-1">
              {busy ? spinner : <Check className="size-3.5" />}
              {t('auto.components.right.sidebar.checks.panel.content.8987d5a3dd', 'Resolved')}
            </span>
          </button>
        ) : null}
        {!resolved || opened ? (
          <>
            {comments.map((comment, index) => (
              <PullRequestReviewComment
                key={comment.id}
                {...context}
                comment={comment}
                showLocation={index === 0 && !resolved}
                queue={index === 0 && !resolved ? queue : undefined}
                replyDisabledReason={replyDisabledReason}
                onReply={onReply && !isThread ? startReply : undefined}
              />
            ))}
            {showReply || showResolve ? (
              <div className="flex flex-col gap-3 border-t border-border p-3 dark:border-border/60">
                {showReply && onReply ? (
                  <div className="flex items-start gap-2">
                    {viewer ? <GitHubUserAvatar {...viewer} className="mt-1.5 size-5" /> : null}
                    <ReviewTextBox
                      textareaRef={replyRef}
                      draftKey={replyKey}
                      imageUploadAddress={replyDisabledReason ? undefined : imageUploadAddress}
                      disabledReason={replyDisabledReason}
                      autoFocus={replying}
                      onSend={(body) => onReply(root, body)}
                      onClose={() => setReplying(false)}
                    />
                  </div>
                ) : null}
                {showResolve ? (
                  <div>
                    <Button
                      type="button"
                      variant="outline-clear"
                      size="sidebar-form"
                      aria-disabled={busy}
                      onClick={() => void toggleResolved()}
                    >
                      {busy ? spinner : null}
                      {resolved
                        ? t('pullRequestSidebar.unresolveConversation', 'Unresolve conversation')
                        : t('pullRequestSidebar.resolveConversation', 'Resolve conversation')}
                    </Button>
                    {resolveFailed ? (
                      <ReviewCommentError>
                        {t(
                          'pullRequestSidebar.couldNotUpdateConversation',
                          "Couldn't update conversation"
                        )}
                      </ReviewCommentError>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}
          </>
        ) : null}
      </article>
    </HiddenCommentFold>
  )
}
