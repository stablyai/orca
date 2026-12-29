import { githubTaskRpcOptions } from '@/lib/work-items/github/github-task-target'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import {
  isHostIdentityContinued,
  isHostIdentityFenceCurrent
} from '@/runtime/rpc/environment-revisions/host-identity-fence'
import { RUNTIME_CONNECTION_CHANGED_MESSAGE } from '@/web/runtime/client/web-runtime-request-registry'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useState, type ReactNode } from 'react'
import { useRequiredField } from '@/components/ui/field-error'
import {
  useUnsentReviewText,
  unsentReviewTextKeys
} from '@/lib/source-control/review/comments/use-unsent-review-text'
import { githubRepoIdentityKey } from '#shared/github/repositories/repository-identity-key'
import type { PRComment } from '#shared/github/comments/comment-types'
import { isMutablePRConversationComment } from '#shared/github/comments/pr-comment-mutability'
import type { ChangeIssueComment } from '#shared/rpc-contract/github/github-issue-params'
import { useCommentField } from '@/components/diff-comments/use-comment-field'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { useGitHubWorkItemTarget } from '@/lib/work-items/github/github-work-item-target-context'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { callRememberedRuntimeWrite } from '@/runtime/rpc/calls/remembered-runtime-write'
import { useGitHubDraftItemKey } from '@/components/github/use-unsent-github-text'
import {
  settleIssueCommentChange,
  invalidateWorkItemDetailsCacheForKey
} from '../load-item-details/work-item-details-cache'

type ItemTarget = NonNullable<ReturnType<typeof useGitHubWorkItemTarget>>

function draftPrefix(itemKey: string, address: NonNullable<ItemTarget['issueComments']>): string {
  const account = address.expectedGhAccount
  return ['issue-edit', itemKey, address.repo, account?.host, account?.user, ''].join('\0')
}

function canEdit(comment: PRComment): boolean {
  return !!comment.viewerDidAuthor && isMutablePRConversationComment(comment)
}

// A refresh can remove the parent of a reply or leave authorship unknown.
export function MissingCommentDrafts({ comments }: { comments: PRComment[] }) {
  const itemKey = useGitHubDraftItemKey()
  const address = useGitHubWorkItemTarget()?.issueComments
  if (!itemKey) {
    return null
  }
  const edits = address && draftPrefix(itemKey, address)
  const replies = `${itemKey}\0reply:`
  const keys = edits ? unsentReviewTextKeys(edits) : []
  keys.push(...unsentReviewTextKeys(replies))
  if (!keys.length) {
    return null
  }
  const visible = new Set<string>()
  for (const comment of comments) {
    visible.add(replies + comment.id)
    if (edits && canEdit(comment)) {
      visible.add(edits + comment.id)
    }
  }
  return keys
    .filter((key) => !visible.has(key))
    .map((key) => <MissingDraft key={key} draftKey={key} />)
}

function MissingDraft({ draftKey }: { draftKey: string }) {
  const text = useUnsentReviewText(draftKey)
  const t = useTranslate()
  if (!text.edited || text.sending || !text.body.trim()) {
    return null
  }
  const label = t(
    'auto.components.GitHubItemDialog.missingComment',
    'You can’t edit or reply here right now. You can still copy your draft.'
  )
  return (
    <div className="mx-4 space-y-2">
      <p role="status" className="text-xs text-muted-foreground">
        {label}
      </p>
      <Textarea readOnly aria-label={label} value={text.body} />
      <Button size="sm" variant="ghost" onClick={text.discard}>
        {t('auto.components.GitHubItemDialog.discardEdit', 'Discard draft')}
      </Button>
    </div>
  )
}

export function IssueCommentBody({
  itemType,
  comment,
  children
}: {
  itemType: 'issue' | 'pr'
  comment: PRComment
  children: ReactNode
}): ReactNode {
  const item = useGitHubWorkItemTarget()
  const itemKey = useGitHubDraftItemKey()
  if (itemType !== 'issue' || !itemKey || !item?.issueComments || !canEdit(comment)) {
    return children
  }
  return (
    <OwnComment
      key={item.issueComments.cacheKey}
      item={item}
      address={item.issueComments}
      draftKey={draftPrefix(itemKey, item.issueComments) + comment.id}
      comment={comment}
    >
      {children}
    </OwnComment>
  )
}

function useIssueCommentChange(
  item: ItemTarget,
  address: NonNullable<ItemTarget['issueComments']>,
  commentId: number,
  baseBody: string
) {
  const t = useTranslate()
  const mounted = useMountedRef()
  const [error, setError] = useState<string | null>(null)

  async function submit(change: ChangeIssueComment['change']): Promise<boolean> {
    const unconfirmed = t(
      'auto.components.GitHubItemDialog.commentChangeFailed',
      'Could not confirm the comment change.'
    )
    const mutation = {
      repositoryKey: githubRepoIdentityKey(item.resource.repository),
      number: item.resource.number
    }
    let sent = false
    function recover(message: string): false {
      // The host may have written even if it no longer has the receipt. Never replay the write.
      if (sent) {
        settleIssueCommentChange({
          ...mutation,
          unconfirmedDeleteId: change.kind === 'delete' ? commentId : undefined
        })
        if (mounted.current && isHostIdentityFenceCurrent(address.fence)) {
          void address.refreshTask?.()
        }
      }
      setError(message)
      return false
    }
    try {
      setError(null)
      const result = await callRememberedRuntimeWrite(
        item.target,
        'github.changeIssueComment',
        {
          repo: address.repo,
          ownerRepo: item.resource.repository,
          expectedGhAccount: address.expectedGhAccount,
          number: item.resource.number,
          commentId,
          baseBody,
          change
        },
        {
          ...githubTaskRpcOptions(readRuntimeStatuses, address.fence),
          beforeSend: () => {
            // Looking up a receipt may outlive the dialog or a reconnect, but never a new host.
            const current = sent
              ? isHostIdentityContinued(address.fence)
              : mounted.current && isHostIdentityFenceCurrent(address.fence)
            if (!current) {
              throw new Error(RUNTIME_CONNECTION_CHANGED_MESSAGE)
            }
            sent = true
          },
          timeoutMs: 30_000
        }
      )
      if (result?.ok !== true) {
        if (result?.ok !== false || typeof result.error !== 'string') {
          return recover(unconfirmed)
        }
        if (
          result.errorCode === 'networkError' ||
          result.errorCode === 'github.commentUnavailable'
        ) {
          return recover(codeHostErrorText(result))
        }
        if (result.errorCode === 'github.commentChanged') {
          invalidateWorkItemDetailsCacheForKey(address.cacheKey)
        }
        setError(codeHostErrorText(result))
        return false
      }
      settleIssueCommentChange(
        {
          ...mutation,
          deletedCommentId: change.kind === 'delete' ? commentId : undefined
        },
        change.kind === 'edit'
          ? { key: address.cacheKey, id: commentId, body: change.body }
          : undefined
      )
      return true
    } catch (error) {
      return recover(readIpcErrorDetail(error) ?? unconfirmed)
    }
  }

  return { submit, error, clearError: () => setError(null) }
}

function OwnComment({
  draftKey,
  item,
  address,
  comment,
  children
}: {
  draftKey: string
  item: ItemTarget
  address: NonNullable<ItemTarget['issueComments']>
  comment: PRComment
  children: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const text = useUnsentReviewText(draftKey)
  const [started, setStarted] = useState(false)
  const editing = started || text.original !== undefined
  const draft = text.edited ? text.body : comment.body
  const baseBody = draft === comment.body ? comment.body : (text.original ?? comment.body)
  const { submit, error, clearError } = useIssueCommentChange(item, address, comment.id, baseBody)
  const conflict = baseBody !== comment.body
  const required = useRequiredField(editing ? draft : '')
  function cancel() {
    clearError()
    text.discard()
    setStarted(false)
  }
  const [deleting, setDeleting] = useState(false)
  const busy = text.sending || deleting
  const field = useCommentField(editing ? draft : '')
  const edit = t('auto.components.GitHubItemDialog.editComment', 'Edit comment')
  const remove = t('auto.components.GitHubItemDialog.deleteComment', 'Delete comment')

  async function deleteComment(): Promise<void> {
    if (
      busy ||
      !address.supported ||
      !(await confirm({
        title: t('auto.components.GitHubItemDialog.deleteCommentTitle', 'Delete this comment?'),
        description: t(
          'auto.components.GitHubItemDialog.deleteCommentDescription',
          'This permanently removes your comment from the GitHub issue.'
        ),
        confirmLabel: t('common.delete', 'Delete'),
        confirmVariant: 'destructive',
        initialFocus: 'cancel'
      }))
    ) {
      return
    }
    setDeleting(true)
    await submit({ kind: 'delete' }).finally(() => setDeleting(false))
  }

  const saveDisabled = !address.supported || busy || conflict || draft === comment.body
  async function save(): Promise<void> {
    if (saveDisabled || !required.validate() || !field.canSubmit) {
      return
    }
    if (await text.send(() => submit({ kind: 'edit', body: draft }))) {
      setStarted(false)
    }
  }

  if (!editing && !address.supported) {
    return <>{children}</>
  }
  function startEditing() {
    clearError()
    setStarted(true)
  }
  return (
    <>
      {(!editing || conflict) && children}
      {editing && (
        <div className="space-y-2">
          {conflict && (
            <p role="alert" className="text-xs text-destructive">
              {t(
                'auto.components.GitHubItemDialog.commentConflict',
                'This comment changed. Copy your draft before cancelling to edit the latest version.'
              )}
            </p>
          )}
          <Textarea
            {...field.props}
            {...required.props}
            aria-label={edit}
            autoFocus={started}
            readOnly={busy}
            value={draft}
            onKeyDown={(event) => {
              if (busy || event.nativeEvent.isComposing) {
                return
              }
              if (event.key === 'Escape') {
                event.stopPropagation()
                event.preventDefault()
                cancel()
              } else if (isScreenSubmitShortcut(event)) {
                event.preventDefault()
                event.stopPropagation()
                if (!event.repeat) {
                  void save()
                }
              }
            }}
            onChange={(event) => {
              clearError()
              text.setEditedBody(event.target.value, baseBody)
            }}
          />
          {required.hint ?? field.hint}
          {!address.supported && (
            <p role="status" className="text-xs text-muted-foreground">
              {t(
                'auto.components.GitHubItemDialog.commentEditUnavailable',
                'Saving is unavailable on this host. You can still copy your draft.'
              )}
            </p>
          )}
        </div>
      )}
      {error && !conflict && (!editing || draft !== comment.body) && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="mt-2 flex justify-end gap-2" aria-busy={busy}>
        <div className="mr-auto min-w-0 flex-1">
          {busy && (
            <span
              role="status"
              className="flex items-center gap-1 text-xs text-muted-foreground animate-in fade-in fill-mode-backwards delay-200"
            >
              <LoadingSpinner className="size-4" />
              {deleting
                ? t('auto.components.GitHubItemDialog.deletingComment', 'Deleting comment…')
                : t('auto.components.GitHubItemDialog.savingComment', 'Saving comment…')}
            </span>
          )}
        </div>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={editing ? cancel : startEditing}
        >
          {editing ? t('common.cancel', 'Cancel') : edit}
        </Button>
        {editing ? (
          <Button type="button" size="sm" disabled={saveDisabled} onClick={() => void save()}>
            {t('common.save', 'Save')}
          </Button>
        ) : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => void deleteComment()}
          >
            {remove}
          </Button>
        )}
      </div>
    </>
  )
}
