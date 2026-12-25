import { useCommentField } from '@/components/diff-comments/use-comment-field'
import React, { useCallback, useState } from 'react'
import { LoaderCircle, Send } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useMountedRef } from '@/hooks/useMountedRef'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { GitHubMarkdownComposer } from '@/components/github/GitHubMarkdownComposer'
import { githubCommentImageUploadAddress } from '@/components/github/github-comment-image-upload-address'
import { getCommentBodySubmitState } from '@/lib/source-control/review/comments/comment-body-submit-state'
import { addIssueCommentForRepo } from '@/components/github/github-work-item-comment-mutations'
import { useUnsentGitHubText } from '@/components/github/use-unsent-github-text'
import type { PRComment } from '../../../../../shared/github/comments/comment-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../shared/github/repositories/repository-identity'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

export function GHCommentComposer({
  className,
  repoPath,
  repoId,
  sourceContext,
  issueNumber,
  itemType,
  prRepo,
  onCommentAdded
}: {
  className?: string
  repoPath: string
  repoId?: string | null
  sourceContext?: TaskSourceContext | null
  issueNumber: number
  itemType: 'issue' | 'pr'
  prRepo?: GitHubOwnerRepo | null
  onCommentAdded: (comment: PRComment) => void
}): React.JSX.Element {
  const t = useTranslate()
  const { body, setBody, sending: submitting, send } = useUnsentGitHubText('comment')
  const [uploading, setUploading] = useState(false)
  const mountedRef = useMountedRef()

  const handleSubmit = useCallback(async () => {
    if (uploading) {
      return
    }
    const bodyState = getCommentBodySubmitState(body)
    if (bodyState.status !== 'ready') {
      return
    }
    const reportFailure = (reason: string | undefined): void => {
      const failed = translate(
        'auto.components.GitHubItemDialog.082515176a',
        'Failed to add comment'
      )
      if (mountedRef.current) {
        toast.error(reason ?? failed)
      } else {
        toast.error(failed, {
          description: [`#${issueNumber}`, reason].filter(Boolean).join(': ')
        })
      }
    }
    try {
      await send(async () => {
        const result = await addIssueCommentForRepo({
          repoPath,
          repoId: repoId ?? undefined,
          sourceContext,
          number: issueNumber,
          body: bodyState.body,
          type: itemType,
          prRepo
        })
        if (result.ok) {
          // Why: use GitHub's returned comment so the optimistic row shows the real login/avatar immediately.
          onCommentAdded(result.comment)
        } else {
          reportFailure(codeHostErrorText(result))
        }
        return result.ok
      })
    } catch (err) {
      reportFailure(readIpcErrorDetail(err))
    }
  }, [
    body,
    uploading,
    mountedRef,
    repoPath,
    repoId,
    sourceContext,
    issueNumber,
    itemType,
    prRepo,
    send,
    onCommentAdded
  ])
  const field = useCommentField(body)

  return (
    <div className={cn('relative', className)}>
      {field.hint}
      <div className={cn('rounded-md', field.hint && 'ring-1 ring-destructive')}>
        <GitHubMarkdownComposer
          errorId={field.props['aria-describedby']}
          imageUploadAddress={githubCommentImageUploadAddress({
            repoPath,
            repoId,
            sourceContext,
            type: itemType,
            prRepo
          })}
          onImageUploadPendingChange={setUploading}
          value={body}
          onChange={setBody}
          placeholder={t('auto.components.GitHubItemDialog.c5c117270e', 'Add a comment…')}
          disabled={submitting}
          minHeightClassName="min-h-28 pb-14 pr-14"
          className="w-full"
          onSubmitShortcut={() => void handleSubmit()}
        />
      </div>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            size="icon-sm"
            onClick={handleSubmit}
            disabled={!field.canSubmit || submitting || uploading}
            className="absolute bottom-3 right-3 shadow-sm"
            aria-label={t('auto.components.GitHubItemDialog.0a73f59e85', 'Send comment')}
          >
            {submitting ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : (
              <Send className="size-4" />
            )}
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          {t('auto.components.GitHubItemDialog.0a73f59e85', 'Send comment')}
        </TooltipContent>
      </Tooltip>
    </div>
  )
}
