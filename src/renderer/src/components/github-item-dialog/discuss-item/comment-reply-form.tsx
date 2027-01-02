import { useCommentField } from '@/components/diff-comments/use-comment-field'
import React, { useCallback, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useMountedRef } from '@/hooks/useMountedRef'
import { cn } from '@/lib/class-names'
import { GitHubMarkdownComposer } from '@/components/github/GitHubMarkdownComposer'
import { useUnsentGitHubText } from '@/components/github/use-unsent-github-text'
import type { GitHubImageUploadAddress } from '@/components/github/github-image-upload'
import { getCommentBodySubmitState } from '@/lib/source-control/review/comments/comment-body-submit-state'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'

export function CommentReplyForm({
  commentId,
  autoFocus,
  focusRef,
  imageUploadAddress,
  className,
  placeholder,
  onCancel,
  onSubmit
}: {
  commentId: number
  /** False when only the unsent text opens the form, so coming back moves neither focus nor scroll. */
  autoFocus: boolean
  focusRef: React.Ref<() => void>
  imageUploadAddress?: GitHubImageUploadAddress
  className?: string
  placeholder: string
  onCancel: () => void
  onSubmit: (body: string) => Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const {
    body,
    setBody,
    sending: submitting,
    send,
    discard
  } = useUnsentGitHubText(`reply:${commentId}`)
  const [uploading, setUploading] = useState(false)
  const mountedRef = useMountedRef()

  const submit = useCallback(async () => {
    const bodyState = getCommentBodySubmitState(body)
    if (bodyState.status !== 'ready' || submitting || uploading) {
      return
    }
    try {
      // Raw draft: conversation replies keep leading indentation that opens a Markdown block.
      await send(() => onSubmit(body))
    } catch (error) {
      if (mountedRef.current) {
        toast.error(
          readIpcErrorDetail(error) ??
            translate('auto.components.GitHubItemDialog.283699bc82', 'Failed to post reply.')
        )
      }
    }
  }, [body, mountedRef, onSubmit, send, submitting, uploading])
  const field = useCommentField(body)

  return (
    <div className={cn('rounded-md border border-border/50 bg-background/60 p-2', className)}>
      {field.hint}
      <div className={cn('rounded-md', field.hint && 'ring-1 ring-destructive')}>
        <GitHubMarkdownComposer
          errorId={field.props['aria-describedby']}
          imageUploadAddress={imageUploadAddress}
          onImageUploadPendingChange={setUploading}
          value={body}
          onChange={setBody}
          placeholder={placeholder}
          disabled={submitting}
          autoFocus={autoFocus}
          focusRef={focusRef}
          minHeightClassName="min-h-24"
          onSubmitShortcut={() => void submit()}
        />
      </div>
      <div className="mt-2 flex justify-end gap-2">
        <Button
          variant="ghost"
          size="sm"
          disabled={submitting}
          onClick={() => {
            discard()
            onCancel()
          }}
        >
          {t('auto.components.GitHubItemDialog.675bc0d638', 'Cancel')}
        </Button>
        <Button
          size="sm"
          disabled={!field.canSubmit || submitting || uploading}
          onClick={() => void submit()}
        >
          {submitting
            ? t('auto.components.GitHubItemDialog.5752c25aff', 'Posting…')
            : t('auto.components.GitHubItemDialog.f64dd90102', 'Reply')}
        </Button>
      </div>
    </div>
  )
}
