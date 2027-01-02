import { useCommentField } from '@/components/diff-comments/use-comment-field'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import React, { useState, type RefObject } from 'react'
import { Send } from 'lucide-react'
import { toast } from 'sonner'
import { RelativeTimeLabel } from '@/components/relative-time-label'
import { Button } from '@/components/ui/button'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { gitHubEmojiMarkdown } from '@/components/github/github-emoji-shortcodes'
import { HiddenCommentFold } from '@/components/github/HiddenCommentFold'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { gitHubSlugApiForTarget } from '@/runtime/repository-github/github-slug-owner-api'
import { getCommentBodySubmitState } from '@/lib/source-control/review/comments/comment-body-submit-state'
import type { PRComment } from '../../../../../shared/github/comments/comment-types'
import {
  savedReviewTextKey,
  useUnsentReviewText
} from '@/lib/source-control/review/comments/use-unsent-review-text'
import { projectViewSourceScope } from '@/store/github/cache/cache-identity'
import { githubWorkItemTargetKey } from '#shared/github/work-items/work-item-target'
import type { GitHubWorkItemProjectOrigin } from '@/components/github/github-work-item-identity'
import { useTranslate } from '@/i18n/use-translate'
import { projectViewErrorMessage } from '../auth-errors/project-view-error-copy'
import { rejectedProjectEdit } from '../auth-errors/rejected-project-edit'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { useCountUnsavedEdit } from './use-count-unsaved-edit'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'

export function CommentsList({
  owner,
  repo,
  host,
  comments,
  sourceTarget,
  unsavedEditsRef,
  onChange
}: {
  owner: string
  repo: string
  host?: string
  comments: PRComment[]
  sourceTarget: RuntimeClientTarget
  unsavedEditsRef: RefObject<number>
  onChange: (update: (current: PRComment[]) => PRComment[]) => void
}): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  return (
    <div className="flex flex-col gap-3">
      {comments.length === 0 ? (
        <div className="text-xs italic text-muted-foreground">
          {t('auto.components.github.project.slug.dialog.Comments.5f104bf855', 'No comments yet.')}
        </div>
      ) : (
        comments.map((c) => (
          <CommentRow
            key={c.id}
            owner={owner}
            repo={repo}
            comment={c}
            unsavedEditsRef={unsavedEditsRef}
            onDelete={async () => {
              const confirmed = await confirm({
                title: t('common.delete', 'Delete'),
                description: t(
                  'auto.components.skills.SkillDelete.confirmPermanent',
                  'This cannot be undone.'
                ),
                confirmLabel: t('common.delete', 'Delete'),
                confirmVariant: 'destructive'
              })
              if (!confirmed) {
                return
              }
              const res = await gitHubSlugApiForTarget(sourceTarget)
                .deleteIssueCommentBySlug({
                  owner,
                  repo,
                  ...(host ? { host } : {}),
                  commentId: c.id,
                  wakeWslDistro: true
                })
                .catch(rejectedProjectEdit)
              if (!res.ok) {
                toast.error(projectViewErrorMessage(res.error))
                return
              }
              onChange((current) => current.filter((x) => x.id !== c.id))
            }}
            onEdit={async (next) => {
              let failure: string
              try {
                const res = await gitHubSlugApiForTarget(sourceTarget).updateIssueCommentBySlug({
                  owner,
                  repo,
                  ...(host ? { host } : {}),
                  commentId: c.id,
                  body: next,
                  wakeWslDistro: true
                })
                if (res.ok) {
                  onChange((current) =>
                    current.map((x) => (x.id === c.id ? { ...x, body: next } : x))
                  )
                  return true
                }
                failure = projectViewErrorMessage(res.error)
              } catch (error) {
                failure = errorMessage(error)
              }
              toast.error(failure)
              return false
            }}
          />
        ))
      )}
    </div>
  )
}

function CommentRow({
  comment,
  unsavedEditsRef,
  onDelete,
  onEdit
}: {
  owner: string
  repo: string
  comment: PRComment
  unsavedEditsRef: RefObject<number>
  onDelete: () => void | Promise<void>
  onEdit: (next: string) => Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const [editing, setEditing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [draft, setDraft] = useState(comment.body)
  useCountUnsavedEdit(editing && draft !== comment.body, unsavedEditsRef)
  const card = (
    <div className="rounded border border-border/50 bg-muted/20 p-3">
      <div className="mb-1 flex items-center justify-between text-[11px] text-muted-foreground">
        <span>
          {comment.author}
          {comment.createdAt ? (
            <>
              {' · '}
              <RelativeTimeLabel at={comment.createdAt} />
            </>
          ) : null}
        </span>
        <div className="flex gap-2">
          <button
            type="button"
            className="hover:underline"
            disabled={saving}
            onClick={() => {
              setDraft(comment.body)
              setEditing(true)
            }}
          >
            {t('auto.components.github.project.slug.dialog.Comments.8564f58542', 'Edit')}
          </button>
          <button type="button" className="hover:underline" onClick={() => void onDelete()}>
            {t('auto.components.github.project.slug.dialog.Comments.463d030ae4', 'Delete')}
          </button>
        </div>
      </div>
      {editing ? (
        <div className="flex flex-col gap-2">
          <textarea
            autoFocus
            data-project-item-editor
            disabled={saving}
            aria-label={t(
              'auto.components.github.project.slug.dialog.Comments.editCommentLabel',
              'Edit comment'
            )}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !isImeOwnedKeyboardEvent(e) && !saving) {
                e.preventDefault()
                setEditing(false)
              }
            }}
            className="min-h-[80px] w-full rounded border border-border/50 bg-background p-2 text-sm"
          />
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={saving || !draft.trim()}
              onClick={() => {
                if (draft === comment.body) {
                  setEditing(false)
                  return
                }
                setSaving(true)
                void onEdit(draft).then((saved) => {
                  setSaving(false)
                  if (saved) {
                    setEditing(false)
                  }
                })
              }}
            >
              {t('auto.components.github.project.slug.dialog.Comments.c3e829b4d9', 'Save')}
            </Button>
            <Button size="sm" variant="ghost" disabled={saving} onClick={() => setEditing(false)}>
              {t('auto.components.github.project.slug.dialog.Comments.c0e576e96b', 'Cancel')}
            </Button>
          </div>
        </div>
      ) : (
        <CommentMarkdown
          content={comment.body}
          bodyImageUrls={comment.bodyImageUrls}
          extension={gitHubEmojiMarkdown}
          variant="document"
        />
      )}
    </div>
  )
  return (
    <HiddenCommentFold hiddenReason={comment.hiddenReason} author={comment.author}>
      {card}
    </HiddenCommentFold>
  )
}

export function NewCommentForm({
  projectOrigin,
  sourceTarget,
  onAdded
}: {
  projectOrigin: GitHubWorkItemProjectOrigin
  sourceTarget: RuntimeClientTarget
  onAdded: (c: PRComment) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { owner, repo, host, number, type } = projectOrigin
  const item = githubWorkItemTargetKey({ repository: projectOrigin, type, number })
  // Slug requests can use a different GitHub login from a registered repo.
  const {
    body: draft,
    setBody: setDraft,
    sending: submitting,
    send
  } = useUnsentReviewText(
    savedReviewTextKey(
      `github-project\0${projectViewSourceScope(sourceTarget)}\0${item}`,
      'comment'
    )
  )
  const field = useCommentField(draft)
  const draftLabel = t(
    'auto.components.github.project.slug.dialog.Comments.1c95937c8b',
    'Write a comment…'
  )
  return (
    <div className="flex flex-col gap-2">
      <textarea
        {...field.props}
        value={draft}
        disabled={submitting}
        onChange={(e) => setDraft(e.target.value)}
        aria-label={draftLabel}
        placeholder={draftLabel}
        className="aria-invalid:ring-1 aria-invalid:ring-destructive aria-invalid:border-destructive min-h-[80px] w-full rounded border border-border/50 bg-background p-2 text-sm"
      />
      {field.hint}
      <div className="flex justify-end">
        <Button
          size="sm"
          disabled={!field.canSubmit || submitting}
          onClick={async () => {
            const bodyState = getCommentBodySubmitState(draft)
            if (bodyState.status !== 'ready') {
              return
            }
            await send(async () => {
              const res = await gitHubSlugApiForTarget(sourceTarget)
                .addIssueCommentBySlug({
                  owner,
                  repo,
                  ...(host ? { host } : {}),
                  number,
                  body: bodyState.body,
                  wakeWslDistro: true
                })
                .catch(rejectedProjectEdit)
              if (!res.ok) {
                toast.error(projectViewErrorMessage(res.error))
                return false
              }
              onAdded(res.comment)
              return true
            }).catch((err: unknown) => console.error('Failed to post the comment:', err))
          }}
        >
          <Send className="mr-1 size-3.5" />{' '}
          {t('auto.components.github.project.slug.dialog.Comments.fd5cccd138', 'Comment')}
        </Button>
      </div>
    </div>
  )
}
