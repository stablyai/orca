import React, { useState } from 'react'
import {
  Bot,
  Check,
  CircleCheck,
  CircleX,
  GitMerge,
  GitPullRequest,
  LoaderCircle,
  Reply
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { CommentReactions } from '@/components/github/CommentReactions'
import { GitHubImageTextarea } from '@/components/github/GitHubImageTextarea'
import { GitHubUserAvatar } from '@/components/github/github-user-avatar'
import { useGitHubImagePending } from '@/components/github/use-github-image-uploads'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { isReviewThreadResolutionInFlight } from '@/store/github/review-threads/review-thread-resolution-in-flight'
import { isBotPRComment } from '../../../../../../shared/source-control/review-comments/pr-comment-audience'
import {
  getPRCommentGroupId,
  isResolvedPRCommentGroup,
  type PRCommentGroup
} from '../../../../../../shared/source-control/review-comments/pr-comment-groups'
import { formatPrCommentRelativeTime } from '../../../../../../shared/source-control/review-comments/pr-comment-time'
import { isMutablePRConversationComment } from '../../../../../../shared/github/comments/pr-comment-mutability'
import type { PRComment } from '../../../../../../shared/github/comments/comment-types'
import {
  getPRCommentGroupActionState,
  isPRCommentGroupQueueableForAI
} from '@/lib/source-control/review/comments/pr-comment-action-state'
import {
  buildCopyText,
  CommentLocationLabel,
  CommentMoreMenu,
  CopyButton
} from '../comments/comment-controls'
import { getPRCommentPresentationClasses } from '../comments/pr-comment-presentation'
import { reviewCommentMarkdown } from '../comments/review-comment-markdown'
import type { PRCommentsListProps } from '../comments/use-comments-list-state'

const SPIN = 'animate-spin motion-reduce:animate-none'
const ACT =
  'inline-flex h-[22px] shrink-0 cursor-pointer items-center gap-1 rounded-[5px] px-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
const FIELD =
  'rounded-md border border-input bg-background text-xs text-foreground outline-none focus:ring-1 focus:ring-ring'
const LOC =
  'min-w-0 truncate rounded px-1 font-mono text-2xs text-muted-foreground hover:bg-accent/50 hover:text-foreground'
const RAIL = 'ml-[9px] flex min-w-0 flex-col gap-1.5 border-l border-panel-border pl-4'
const MD_CLS = getPRCommentPresentationClasses().commentBodyMarkdown

export type ActivityEventIcon = 'ok' | 'bad' | 'run' | 'merged' | 'pr'
export type ActivityEventEntry = {
  type: 'event'
  key: string
  t: number
  agent: boolean
  ic: ActivityEventIcon
  actor?: string | null
  pre?: string
  txt: string
  code?: string | null
  at?: string | null
}
const ICONS: Record<ActivityEventIcon, [typeof CircleCheck, string]> = {
  ok: [CircleCheck, 'text-status-success'],
  bad: [CircleX, 'text-destructive'],
  run: [LoaderCircle, `text-status-warning-text ${SPIN}`],
  merged: [GitMerge, 'text-purple-600 dark:text-purple-400'],
  pr: [GitPullRequest, 'text-muted-foreground/70']
}

export function ActivityEventRow(p: { e: ActivityEventEntry; now: number }): React.JSX.Element {
  const t = useTranslate()
  const { e, now } = p
  const [Icon, tone] = ICONS[e.ic]
  return (
    <div className="flex min-w-0 items-start gap-2 text-xs leading-[1.45] text-muted-foreground">
      <span className="flex size-[18px] shrink-0 items-center justify-center">
        <Icon className={cn('size-3.5', tone)} />
      </span>
      <div className="min-w-0 flex-1 break-words">
        {e.pre && `${e.pre} `}
        {e.actor && <span className="font-medium text-foreground">{e.actor}</span>}
        {e.txt && `${e.actor ? ' ' : ''}${e.txt}`}
        {/* A branch name reads as part of the sentence, in its face. */}
        {e.code && ` ${e.code}`}
        {e.at && (
          <span className="ml-1.5 whitespace-nowrap text-2xs tabular-nums text-muted-foreground/70">
            {formatPrCommentRelativeTime(e.at, now, t)}
          </span>
        )}
      </div>
    </div>
  )
}

export const groupComments = (g: PRCommentGroup): PRComment[] =>
  g.kind === 'thread' ? [g.root, ...g.replies] : [g.comment]

function ActBtn(p: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" {...p} className={cn(ACT, p.className)} />
}

export function ReviewCommentThread(
  p: PRCommentsListProps & {
    group: PRCommentGroup
    now: number
    isQueued: boolean
    botAuthorOverrides: ReadonlySet<string>
    onToggleQueue?: (id: string) => void
  }
): React.JSX.Element | null {
  const t = useTranslate()
  const { group, now, isQueued, botAuthorOverrides: bots, onResolve, onReply } = p
  const { onEditComment, onDeleteComment, onSetReaction, onOpenLocation, onToggleQueue } = p
  const list = groupComments(group)
  const root = list[0]
  const groupId = getPRCommentGroupId(group)
  const tid = root?.threadId
  const actionState = getPRCommentGroupActionState(group)
  const inFlight = useAppStoreKeyWhen(
    Boolean(tid),
    'reviewThreadResolutionsInFlight',
    (m) => isReviewThreadResolutionInFlight({ reviewThreadResolutionsInFlight: m }, tid!),
    false
  )
  const editImg = useGitHubImagePending()
  const [resolving, setResolving] = useState(false)
  const [peekResolved, setPeekResolved] = useState(false)
  const [edit, setEdit] = useState<{ id: number; draft: string; saving: boolean } | null>(null)
  const [reply, setReply] = useState<{
    draft: string
    sending: boolean
    err: string | null
  } | null>(null)
  if (!root) {
    return null
  }
  const saveEdit = (c: PRComment) => {
    const val = edit?.draft.trim() ?? ''
    if (!edit || edit.id !== c.id || editImg.pendingRef.current || edit.saving || !onEditComment) {
      return
    }
    if (!val || val === c.body) {
      setEdit(null)
      return
    }
    setEdit((s) => (s?.id === c.id ? { ...s, saving: true } : s))
    void onEditComment(c, val)
      .then((ok) => setEdit((s) => (s?.id !== c.id ? s : ok ? null : { ...s, saving: false })))
      .catch(() => setEdit((s) => (s?.id === c.id ? { ...s, saving: false } : s)))
  }
  const busy = resolving || inFlight
  const resIcon = busy ? (
    <LoaderCircle className={cn('size-3.5 shrink-0', SPIN)} />
  ) : (
    <Check className="size-3.5 shrink-0" />
  )
  const doResolve = (next: boolean) => {
    if (!tid || !onResolve || busy) {
      return
    }
    setResolving(true)
    void Promise.resolve(onResolve(tid, next))
      .catch(() => {})
      .finally(() => setResolving(false))
  }
  const isResolved = isResolvedPRCommentGroup(group)
  const canUnresolve = Boolean(tid && onResolve && actionState === 'resolved')
  const canResolve = Boolean(tid && onResolve && actionState === 'open')
  if (isResolved && !peekResolved) {
    const txt = t('pullRequestSidebar.resolvedBy', 'Resolved · {{author}}', { author: root.author })
    const locCls = 'min-w-0 truncate font-mono text-2xs text-muted-foreground/70'
    return (
      <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground/70">
        <span className="flex size-[18px] shrink-0 items-center justify-center">{resIcon}</span>
        <button
          type="button"
          className="min-w-0 cursor-pointer truncate text-left hover:text-foreground"
          onClick={() => setPeekResolved(true)}
        >
          {txt}
        </button>
        <CommentLocationLabel comment={root} className={locCls} onOpenLocation={onOpenLocation} />
        {canUnresolve && (
          <ActBtn disabled={busy} onClick={() => doResolve(false)}>
            {t('menu.undo', 'Undo')}
          </ActBtn>
        )}
      </div>
    )
  }

  const canQueue = Boolean(onToggleQueue && isPRCommentGroupQueueableForAI(group))
  const canReply = Boolean(onReply && !p.commentsDisabled)
  const sendReply = () => {
    const val = reply?.draft.trim() ?? ''
    if (!canReply || !onReply || !val || reply?.sending) {
      return
    }
    const failTxt = t('auto.components.PullRequestPage.5821aab360', 'Failed to post reply.')
    const setErr = (err: string) => setReply((s) => (s ? { ...s, sending: false, err } : s))
    setReply((s) => (s ? { ...s, sending: true, err: null } : s))
    void onReply(root, val)
      .then((r) => (r.ok ? setReply(null) : setErr(codeHostErrorText(r) ?? r.error)))
      .catch(() => setErr(failTxt))
  }
  const onReplyKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && !reply?.sending && !isImeCompositionKeyDown(e)) {
      e.stopPropagation()
      setReply(null)
    } else if (e.key === 'Enter' && !isImeCompositionKeyDown(e)) {
      e.preventDefault()
      sendReply()
    }
  }
  const head = (c: PRComment, isRoot: boolean) => {
    const mut = isMutablePRConversationComment(c)
    const onEd =
      mut && onEditComment && !edit?.saving
        ? () => setEdit({ id: c.id, draft: c.body, saving: false })
        : undefined
    const onDel = mut && onDeleteComment ? () => onDeleteComment(c) : undefined
    const cls = cn('flex min-w-0 items-center', isRoot ? 'gap-2 text-xs' : 'gap-1.5 text-xs')
    const av = isRoot ? 'size-[18px] shrink-0 text-3xs' : 'size-4 shrink-0 text-3xs'
    return (
      <div className={cls}>
        <GitHubUserAvatar login={c.author} avatarUrl={c.authorAvatarUrl} className={av} />
        <span title={c.author} className="min-w-0 truncate font-medium text-foreground">
          {c.author}
        </span>
        {isRoot && isBotPRComment(c, bots) && (
          <span className="shrink-0 rounded-full bg-secondary px-1.5 py-px text-3xs font-medium text-muted-foreground">
            {t('pullRequestSidebar.botTag', 'bot')}
          </span>
        )}
        {isRoot && (
          <CommentLocationLabel comment={c} className={LOC} onOpenLocation={onOpenLocation} />
        )}
        <span className="ml-auto shrink-0 text-2xs tabular-nums text-muted-foreground/70">
          {formatPrCommentRelativeTime(c.createdAt, now, t)}
        </span>
        <CopyButton text={buildCopyText(c)} />
        <CommentMoreMenu
          comment={c}
          botAuthorOverrides={bots}
          onStartEdit={onEd}
          onDelete={onDel}
        />
      </div>
    )
  }
  const editUp = p.editImageUploadAddress
    ? { address: p.editImageUploadAddress, onPending: editImg.onPending }
    : undefined
  const replyLbl = t('auto.components.GitHubItemDialog.f64dd90102', 'Reply')
  const onEditEsc = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && !edit?.saving && !isImeCompositionKeyDown(e)) {
      e.stopPropagation()
      setEdit(null)
    }
  }
  return (
    <div className="flex min-w-0 flex-col gap-1 py-0.5" data-testid="pr-activity-thread">
      {head(root, true)}
      <div className={RAIL} data-testid="pr-thread-rail">
        {list.map((c, i) => (
          <div
            key={c.id}
            className={cn('min-w-0 space-y-1', i > 0 && 'border-t border-border/50 pt-1.5')}
          >
            {i > 0 && head(c, false)}
            {edit?.id === c.id && onEditComment ? (
              <div className="space-y-1.5">
                <GitHubImageTextarea
                  autoFocus
                  rows={3}
                  value={edit.draft}
                  disabled={edit.saving}
                  onValueChange={(v) => setEdit((s) => (s ? { ...s, draft: v } : s))}
                  imageUpload={editUp}
                  onKeyDown={onEditEsc}
                  className={cn(FIELD, 'w-full p-2')}
                />
                <div className="flex gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    disabled={edit.saving || editImg.pending}
                    onClick={() => saveEdit(c)}
                  >
                    {edit.saving && <LoaderCircle className={cn('size-3', SPIN)} />}
                    {t('auto.components.right.sidebar.ChecksPanel.2ab7fd4b6d', 'Save')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={edit.saving}
                    onClick={() => setEdit(null)}
                  >
                    {t('auto.components.right.sidebar.ChecksPanel.058039787c', 'Cancel')}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="min-w-0 text-[12.5px] leading-[1.48] text-foreground/90">
                <CommentMarkdown
                  content={c.body}
                  className={MD_CLS}
                  extension={reviewCommentMarkdown}
                  bodyImageUrls={c.bodyImageUrls}
                />
              </div>
            )}
            {(c.reactions?.length || (onSetReaction && c.reactionSubjectId)) && (
              <CommentReactions
                reactions={c.reactions}
                onReactionChange={
                  onSetReaction && c.reactionSubjectId
                    ? (k, r) => onSetReaction(c, k, r)
                    : undefined
                }
              />
            )}
          </div>
        ))}
        <div className="-ml-1.5 flex flex-wrap items-center gap-0.5">
          {(canResolve || (isResolved && canUnresolve)) && (
            <ActBtn disabled={busy} onClick={() => doResolve(!isResolved)}>
              {resIcon}
              {isResolved
                ? t('menu.undo', 'Undo')
                : t('auto.components.right.sidebar.checks.panel.content.0c96cd25e5', 'Resolve')}
            </ActBtn>
          )}
          {isResolved && (
            <ActBtn onClick={() => setPeekResolved(false)}>
              {t('auto.components.GitLabItemDialog.028bde664e', 'Hide')}
            </ActBtn>
          )}
          {onReply && (
            <ActBtn
              disabled={!canReply || Boolean(reply?.sending)}
              title={!canReply ? p.commentsDisabledReason : undefined}
              onClick={() =>
                !reply?.sending &&
                setReply((v) => (v ? null : { draft: '', sending: false, err: null }))
              }
            >
              <Reply className="size-3" />
              {replyLbl}
            </ActBtn>
          )}
          {canQueue && (
            <ActBtn
              aria-pressed={isQueued}
              className={isQueued ? 'bg-secondary text-foreground' : undefined}
              onClick={() => onToggleQueue?.(groupId)}
            >
              <Bot className="size-3" />
              {isQueued
                ? t('auto.components.right.sidebar.checks.panel.content.b4e8a1c902', 'Queued')
                : t(
                    'auto.components.right.sidebar.checks.panel.content.f8a2c91d04',
                    'Queue for agent'
                  )}
            </ActBtn>
          )}
        </div>
      </div>
      {reply && (
        <div className="space-y-1 pl-[26px] pt-0.5">
          <div className="flex items-center gap-1.5">
            <ImeInput
              autoFocus
              type="text"
              value={reply.draft}
              disabled={reply.sending || !canReply}
              placeholder={t('pullRequestSidebar.writeReply', 'Write a reply…')}
              onChange={(e) => setReply((s) => (s ? { ...s, draft: e.target.value } : s))}
              onKeyDown={onReplyKey}
              className={cn(FIELD, 'h-[26px] min-w-0 flex-1 px-2')}
            />
            <Button
              type="button"
              size="xs"
              disabled={!canReply || !reply.draft.trim() || reply.sending}
              onClick={sendReply}
            >
              {reply.sending && <LoaderCircle className={cn('size-3', SPIN)} />}
              {replyLbl}
            </Button>
          </div>
          {reply.err && <div className="text-xs text-destructive">{reply.err}</div>}
        </div>
      )}
    </div>
  )
}
