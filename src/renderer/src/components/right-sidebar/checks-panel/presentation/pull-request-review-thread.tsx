import { useLayoutEffect, useRef, useState } from 'react'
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
  savedReviewTextKey
} from '@/lib/source-control/review/comments/use-unsent-review-text'
import type { PRCommentGroup } from '#shared/source-control/review-comments/pr-comment-groups'
import { useReviewThreadResolutionInFlight } from '../comments/comment-controls'
import { PullRequestReviewComment, type ReviewCommentContext } from './pull-request-review-comment'
import { BusyLabel, ReviewTextBox } from './pull-request-review-text-box'

export function PullRequestReviewThread({
  group,
  queue,
  viewer,
  imageUploadAddress,
  replyDisabledReason,
  onReply,
  onResolve,
  ...context
}: ReviewCommentContext & {
  group: PRCommentGroup
  queue?: React.ComponentProps<typeof PullRequestReviewComment>['queue']
  viewer?: { login: string; avatarUrl?: string }
  replyDisabledReason?: string
}): React.JSX.Element {
  const t = useTranslate()
  const comments = group.kind === 'thread' ? [group.root, ...group.replies] : [group.comment]
  const root = comments[0]
  const state = getPRCommentGroupActionState(group)
  const resolved = state === 'resolved'
  const { threadId } = root
  const inFlight = useReviewThreadResolutionInFlight(threadId)
  const [resolving, setResolving] = useState(false)
  const [opened, setOpened] = useState(false)
  const [replying, setReplying] = useState(false)
  const pressedRef = useRef(false)
  const foldRef = useRef<HTMLButtonElement>(null)
  const resolveRef = useRef<HTMLButtonElement>(null)
  const replyRef = useRef<HTMLTextAreaElement>(null)
  const busy = resolving || inFlight
  const toggleResolved = async (): Promise<void> => {
    if (!threadId || !onResolve || busy) {
      return
    }
    pressedRef.current = true
    setResolving(true)
    setOpened(resolved)
    // The caller says why a change was refused, as it can outlast this card.
    await Promise.resolve(onResolve(threadId, !resolved)).catch(() => false)
    setResolving(false)
  }
  useLayoutEffect(() => {
    // Folding, or a refusal that unfolds, removes the button that had focus.
    if (pressedRef.current && document.activeElement === document.body) {
      ;(foldRef.current ?? resolveRef.current)?.focus()
    }
    pressedRef.current = resolving
  }, [resolved, resolving])
  const startReply = (): void => {
    discardBlankReviewTexts(savedReviewTextKey(context.reviewKey, 'reply:'))
    setReplying(true)
    // A box that is already open; a new one takes the focus as it mounts.
    replyRef.current?.focus()
  }
  const count = comments.length
  const countLabel =
    count === 1
      ? t('components.native-chat.githubPeek.oneComment', '1 comment')
      : t('components.native-chat.githubPeek.comments', '{{count}} comments', { count })
  const footer = (
    <div className="flex empty:hidden flex-col gap-3 border-t border-border p-3 dark:border-border/60">
      {/* Text can wait under any comment of the thread, not only its first. */}
      {onReply
        ? comments.map((comment) => (
            <ReviewTextBox
              key={comment.id}
              open={comment === root && (group.kind === 'thread' || replying)}
              textareaRef={comment === root ? replyRef : undefined}
              draftKey={savedReviewTextKey(context.reviewKey, `reply:${comment.id}`)}
              avatar={viewer ? <GitHubUserAvatar {...viewer} className="mt-1.5 size-5" /> : null}
              imageUploadAddress={imageUploadAddress}
              disabledReason={replyDisabledReason}
              autoFocus={replying}
              onSend={(body) => onReply(comment, body)}
              onClose={() => setReplying(false)}
            />
          ))
        : null}
      {threadId && onResolve && state !== 'conversation' ? (
        <div>
          <Button
            type="button"
            ref={resolveRef}
            variant="outline-clear"
            size="sidebar-form"
            aria-disabled={busy}
            onClick={() => void toggleResolved()}
          >
            <BusyLabel busy={busy}>
              {resolved
                ? t('pullRequestSidebar.unresolveConversation', 'Unresolve conversation')
                : t('pullRequestSidebar.resolveConversation', 'Resolve conversation')}
            </BusyLabel>
          </Button>
        </div>
      ) : null}
    </div>
  )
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
              {busy ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : (
                <Check className="size-3.5" />
              )}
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
                onStartReply={onReply && group.kind !== 'thread' ? startReply : undefined}
                replyDisabledReason={replyDisabledReason}
              />
            ))}
            {footer}
          </>
        ) : null}
      </article>
    </HiddenCommentFold>
  )
}
