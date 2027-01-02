import { useLayoutEffect, useRef, useState } from 'react'
import { Copy, FileText, Reply, Sparkles } from 'lucide-react'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { CommentReactions } from '@/components/github/CommentReactions'
import { GitHubUserAvatar } from '@/components/github/github-user-avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { copyClipboardText } from '@/lib/clipboard/copy-clipboard-text'
import { useHasUnsentReviewText } from '@/lib/source-control/review/comments/use-unsent-review-text'
import type { PRComment } from '#shared/github/comments/comment-types'
import { isMutablePRConversationComment } from '#shared/github/comments/pr-comment-mutability'
import { isBotPRComment } from '#shared/source-control/review-comments/pr-comment-audience'
import { formatPrCommentRelativeTime } from '#shared/source-control/review-comments/pr-comment-time'
import { buildCopyText, CommentMoreMenu } from '../comments/comment-controls'
import type { PRCommentsListProps } from '../comments/use-comments-list-state'
import { reviewCommentDocumentMarkdown } from '../comments/review-comment-markdown'
import { ReviewTextBox } from './pull-request-review-text-box'
import './pull-request-markdown.css'
import './pull-request-review-comment.css'

export type ReviewCommentContext = Partial<PRCommentsListProps> & {
  reviewKey: string
  now: number
  githubRepo?: React.ComponentProps<typeof CommentMarkdown>['githubRepo']
  botAuthorOverrides: ReadonlySet<string>
}

const LONG_COMMENT_LENGTH = 1200
const CUT_HEIGHT = 200

function cutHeight(clip: HTMLElement): number | null {
  const top = clip.getBoundingClientRect().top
  const ends = [...(clip.firstElementChild?.children ?? [])]
    .filter((block) => !/^H\d$/.test(block.tagName))
    .map((block) => block.getBoundingClientRect().bottom - top)
  const end = ends.findLast((bottom) => bottom <= CUT_HEIGHT) ?? ends[0]
  return end === ends.at(-1) ? null : end
}

function CommentText(props: Pick<ReviewCommentContext, 'githubRepo'> & { comment: PRComment }) {
  const { comment, githubRepo } = props
  const t = useTranslate()
  const [whole, setWhole] = useState(false)
  const [height, setHeight] = useState<number | null>(null)
  const long = comment.body.length > LONG_COMMENT_LENGTH
  const clipRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const clip = clipRef.current
    if (!clip?.firstElementChild || !long) {
      return
    }
    const measure = (): void => setHeight(cutHeight(clip))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(clip.firstElementChild)
    return () => observer.disconnect()
  }, [long])
  return (
    <>
      <div
        ref={clipRef}
        data-slot="pull-request-comment"
        className="overflow-clip wrap-anywhere [&_summary]:list-none"
        // Tab also reaches the links below the cut.
        onFocusCapture={({ currentTarget, target }) => {
          const end = currentTarget.getBoundingClientRect().bottom
          setWhole((shown) => shown || target.getBoundingClientRect().bottom > end)
        }}
        style={{ maxHeight: long && !whole && height !== null ? height : undefined }}
      >
        <CommentMarkdown
          content={comment.body}
          bodyImageUrls={comment.bodyImageUrls}
          githubRepo={githubRepo}
          variant="document"
          extension={reviewCommentDocumentMarkdown}
          className="pull-request-markdown"
        />
      </div>
      {long && height !== null ? (
        <div className="mt-5 text-[13px] leading-5">
          <Button
            type="button"
            variant="link-muted"
            size="inlineInherit"
            aria-expanded={whole}
            onClick={() => setWhole(!whole)}
          >
            {whole
              ? t('auto.components.automations.AutomationPromptDisclosure.showLess', 'Show less')
              : t('auto.components.automations.AutomationPromptDisclosure.showMore', 'Show more')}
          </Button>
        </div>
      ) : null}
    </>
  )
}

function CommentLocation({ comment, onOpen }: { comment: PRComment; onOpen?: () => void }) {
  const t = useTranslate()
  const { path = '', line, startLine, isOutdated } = comment
  const nameStart = path.lastIndexOf('/') + 1
  const lines = line ? `:${startLine && startLine !== line ? `${startLine}-` : ''}${line}` : ''
  return (
    <div className="mt-1 mr-3 ml-2 flex font-mono text-xs leading-4 text-muted-foreground">
      <button
        type="button"
        title={path}
        disabled={!onOpen}
        // One line high and wrapping upwards: the folders drop out of sight when the name needs the room.
        className="flex h-4 min-w-0 flex-wrap-reverse content-end overflow-hidden rounded px-1 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 enabled:cursor-pointer enabled:hover:text-foreground enabled:hover:underline @min-[600px]/card:flex-nowrap"
        onClick={onOpen}
      >
        {/* Dropped folders would still hold their width and push "Outdated" away from the name. */}
        {isOutdated ? null : (
          <span className="min-w-0 truncate @min-[600px]/card:shrink-[1000]">
            {path.slice(0, nameStart)}
          </span>
        )}
        <span className="max-w-full min-w-0 truncate @min-[600px]/card:shrink-0">
          {`${path.slice(nameStart)}${lines}`}
        </span>
      </button>
      {isOutdated ? (
        <span className="shrink-0">| {t('pullRequestSidebar.outdated', 'Outdated')}</span>
      ) : null}
    </div>
  )
}

export function PullRequestReviewComment(
  props: ReviewCommentContext & {
    comment: PRComment
    showLocation: boolean
    queue?: { queued: boolean; onToggle: () => void }
    onStartReply?: () => void
    replyDisabledReason?: string
  }
): React.JSX.Element {
  const t = useTranslate()
  const { comment, showLocation, queue, onStartReply, replyDisabledReason } = props
  const { onOpenLocation, onEditComment, onDeleteComment, onSetReaction } = props
  const [pickerSlot, setPickerSlot] = useState<HTMLElement | null>(null)
  const replyChosenRef = useRef(false)
  const editKey = `${props.reviewKey}::edit:${comment.id}`
  const hasUnsentEdit = useHasUnsentReviewText(editKey)
  const [edit, setEdit] = useState<'started' | 'closed' | 'closedWithFocus'>('closed')
  const mutable = isMutablePRConversationComment(comment)
  const editing = Boolean(mutable && onEditComment && (edit === 'started' || hasUnsentEdit))
  // LEFT and outdated threads can refer to lines from an earlier revision.
  const { path, side, isOutdated, startLine, line } = comment
  const jumpLine = side === 'LEFT' || isOutdated ? undefined : (startLine ?? line)
  const openFile = path && onOpenLocation ? () => onOpenLocation(path, jumpLine) : undefined
  const copyFailed = t('auto.components.editor.CheckRunCopyButton.failed', "Couldn't copy")
  const queueLabel = queue?.queued
    ? t('pullRequestSidebar.removeFromQueue', 'Remove from queue')
    : t('auto.components.right.sidebar.checks.panel.content.f8a2c91d04', 'Queue for agent')
  const moreItems = (
    <>
      {onStartReply ? (
        <div title={replyDisabledReason}>
          <DropdownMenuItem
            disabled={Boolean(replyDisabledReason)}
            onSelect={() => (replyChosenRef.current = true)}
          >
            <Reply />
            {t('auto.components.right.sidebar.checks.panel.content.c1f6fc006a', 'Reply')}
          </DropdownMenuItem>
        </div>
      ) : null}
      <DropdownMenuItem
        onSelect={() =>
          void copyClipboardText({ text: buildCopyText(comment), failureMessage: copyFailed })
        }
      >
        <Copy />
        {t('auto.components.right.sidebar.checks.panel.content.copyComment', 'Copy comment')}
      </DropdownMenuItem>
      {openFile && !showLocation ? (
        <DropdownMenuItem onSelect={openFile}>
          <FileText />
          {t('auto.components.terminal.pane.TerminalLinkActionPopover.openFile', 'Open file')}
        </DropdownMenuItem>
      ) : null}
    </>
  )
  const actions = (
    // Zero width at rest, so the name keeps the room and the buttons stay reachable from the keyboard.
    <div className="-my-0.5 flex shrink-0 bg-secondary can-hover:w-0 can-hover:overflow-hidden group-hover/comment:-mr-1 group-hover/comment:w-auto group-hover/comment:overflow-visible group-has-focus-visible/byline:w-auto group-has-focus-visible/byline:overflow-visible group-has-aria-expanded/byline:w-auto group-has-aria-expanded/byline:overflow-visible dark:bg-card">
      {queue ? (
        <Button
          type="button"
          variant="muted-field-icon"
          size="icon-xs"
          title={queueLabel}
          aria-label={queueLabel}
          onClick={queue.onToggle}
        >
          <Sparkles className="size-4" />
        </Button>
      ) : null}
      <span ref={setPickerSlot} className="contents" />
      <CommentMoreMenu
        comment={comment}
        botAuthorOverrides={props.botAuthorOverrides}
        onStartEdit={mutable && onEditComment ? () => setEdit('started') : undefined}
        onDelete={mutable && onDeleteComment ? () => onDeleteComment(comment) : undefined}
        onCloseAutoFocus={(event) => {
          if (replyChosenRef.current) {
            // Open the box only now, or the closing menu takes the focus from it.
            replyChosenRef.current = false
            event.preventDefault()
            onStartReply?.()
          }
        }}
        leadingItems={moreItems}
        buttonRef={(more) => {
          if (more && edit === 'closedWithFocus') {
            // A save can land after the reader scrolled on.
            more.focus({ preventScroll: true })
            setEdit('closed')
          }
        }}
      />
    </div>
  )
  return (
    <div className="group/comment min-w-0 border-border not-first:border-t dark:border-border/60">
      <div className="group/byline flex items-center gap-2 px-3 pt-3 text-[13px] leading-5">
        <GitHubUserAvatar
          login={comment.author}
          avatarUrl={comment.authorAvatarUrl}
          className="size-5"
        />
        <span title={comment.author} className="min-w-[5ch] shrink-[1000] truncate font-medium">
          {comment.author}
        </span>
        {isBotPRComment(comment, props.botAuthorOverrides) ? (
          <Badge variant="reviewBot">
            {t('auto.components.right.sidebar.checks.panel.content.2ba0a32bdd', 'bot')}
          </Badge>
        ) : null}
        {/* Without room, the actions lie over the end of the line instead of leaving the card. */}
        <div className="ml-auto flex min-w-0 items-center justify-end">
          <span className="shrink-0 bg-secondary text-xs leading-5 text-muted-foreground tabular-nums can-hover:group-hover/comment:not-last:hidden can-hover:group-has-focus-visible/byline:not-last:hidden can-hover:group-has-aria-expanded/byline:not-last:hidden dark:bg-card">
            {formatPrCommentRelativeTime(comment.createdAt, props.now, t)}
          </span>
          {editing ? null : actions}
        </div>
      </div>
      {showLocation && path ? <CommentLocation comment={comment} onOpen={openFile} /> : null}
      <div className="px-3 pt-2 pb-3 text-sm leading-[22px]">
        {editing && onEditComment ? (
          <ReviewTextBox
            open
            draftKey={editKey}
            original={comment.body}
            autoFocus={edit === 'started'}
            imageUploadAddress={props.editImageUploadAddress}
            onSend={(body) => onEditComment(comment, body)}
            onClose={(heldFocus) => setEdit(heldFocus ? 'closedWithFocus' : 'closed')}
          />
        ) : (
          <>
            <CommentText comment={comment} githubRepo={props.githubRepo} />
            <CommentReactions
              reactions={comment.reactions}
              className="empty:hidden"
              pickerSlot={pickerSlot}
              onReactionChange={
                comment.reactionSubjectId && onSetReaction
                  ? (content, reacted) => onSetReaction(comment, content, reacted)
                  : undefined
              }
            />
          </>
        )}
      </div>
    </div>
  )
}
