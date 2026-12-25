import { useCommentField } from '@/components/diff-comments/use-comment-field'
import { useGitHubImagePending } from '@/components/github/use-github-image-uploads'
import { githubCommentImageUploadAddress } from '@/components/github/github-comment-image-upload-address'
import { useUnsentGitHubText } from '@/components/github/use-unsent-github-text'
import React, { useCallback, useEffect, useRef } from 'react'
import { LoaderCircle, Send } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useMountedRef } from '@/hooks/useMountedRef'
import { cn } from '@/lib/class-names'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { getCommentBodySubmitState } from '@/lib/source-control/review/comments/comment-body-submit-state'
import { addIssueCommentForRepo } from '@/components/github/github-work-item-comment-mutations'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../shared/github/repositories/repository-identity'
import type { PRComment } from '../../../../../shared/github/comments/comment-types'
import type { TaskSourceContext } from '../../../../../shared/work-items/task-source-context'
import type { MentionOption } from '../page-types'
import { MentionTextarea } from '../mentions/textarea'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'

export function GHCommentComposer({
  className,
  repoPath,
  repoId,
  sourceContext,
  issueNumber,
  itemType,
  prRepo,
  mentionOptions,
  mentionError,
  onCommentAdded
}: {
  className?: string
  repoPath: string
  repoId?: string | null
  sourceContext?: TaskSourceContext | null
  issueNumber: number
  itemType: 'issue' | 'pr'
  prRepo?: GitHubOwnerRepo | null
  mentionError?: string | null
  mentionOptions: MentionOption[]
  onCommentAdded: (comment: PRComment) => void
}): React.JSX.Element {
  const t = useTranslate()
  const images = useGitHubImagePending()
  const { body, setBody, sending: submitting, send } = useUnsentGitHubText('comment')
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const mountedRef = useMountedRef()

  const autoGrow = useCallback(() => {
    const el = textareaRef.current
    if (!el) {
      return
    }
    el.style.height = 'auto'
    el.style.height = `${Math.max(80, Math.min(el.scrollHeight, 240))}px`
  }, [])
  // Restored text opens at its height.
  useEffect(autoGrow, [autoGrow])

  const handleSubmit = useCallback(async () => {
    if (images.pendingRef.current) {
      return
    }
    const bodyState = getCommentBodySubmitState(body)
    if (bodyState.status !== 'ready') {
      return
    }
    const reportFailure = (reason: string | undefined): void => {
      const failed = translate(
        'auto.components.PullRequestPage.1208347ac0',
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
      const sent = await send(async () => {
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
          // Why: use GitHub's returned comment so the optimistic row shows the real login/avatar without a reopen.
          onCommentAdded(result.comment)
        } else {
          reportFailure(codeHostErrorText(result))
        }
        return result.ok
      })
      if (sent) {
        requestAnimationFrame(autoGrow)
      }
    } catch (err) {
      reportFailure(readIpcErrorDetail(err))
    }
  }, [
    autoGrow,
    images.pendingRef,
    body,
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

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (isScreenSubmitShortcut(e)) {
        e.preventDefault()
        handleSubmit()
      }
    },
    [handleSubmit]
  )

  return (
    <div className={cn('relative', className)}>
      {field.hint}
      <MentionTextarea
        fieldProps={field.props}
        imageUpload={{
          address: githubCommentImageUploadAddress({
            repoPath,
            repoId,
            sourceContext,
            type: itemType,
            prRepo
          }),
          onPending: images.onPending,
          enabled: !submitting
        }}
        textareaRef={textareaRef}
        value={body}
        onValueChange={(nextValue) => {
          setBody(nextValue)
          requestAnimationFrame(autoGrow)
        }}
        onKeyDown={handleKeyDown}
        placeholder={t('auto.components.PullRequestPage.d2030fc8cd', 'Add a comment…')}
        rows={4}
        mentionOptions={mentionOptions}
        mentionError={mentionError}
        wrapperClassName="flex min-h-20 w-full items-stretch"
        className="scrollbar-sleek block h-20 max-h-[240px] min-h-20 w-full resize-none overflow-y-auto rounded-md border border-input bg-card px-3 py-2 pb-12 pr-12 text-[13px] leading-5 placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      />
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            size="icon-sm"
            onClick={handleSubmit}
            disabled={!field.canSubmit || submitting || images.pending}
            className="absolute bottom-3 right-3 shadow-sm"
            aria-label={t('auto.components.PullRequestPage.161d91ef02', 'Send comment')}
          >
            {submitting ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : (
              <Send className="size-4" />
            )}
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          {t('auto.components.PullRequestPage.161d91ef02', 'Send comment')}
        </TooltipContent>
      </Tooltip>
    </div>
  )
}
