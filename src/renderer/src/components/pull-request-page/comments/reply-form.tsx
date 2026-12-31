import { useCommentField } from '@/components/diff-comments/use-comment-field'
import { useGitHubImagePending } from '@/components/github/use-github-image-uploads'
import { focusTextareaAtEnd } from '@/components/github/focus-textarea-at-end'
import type { GitHubImageUploadAddress } from '@/components/github/github-image-upload'
import { useUnsentGitHubText } from '@/components/github/use-unsent-github-text'
import React, { useCallback, useEffect, useImperativeHandle, useRef } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useMountedRef } from '@/hooks/useMountedRef'
import { cn } from '@/lib/class-names'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { getCommentBodySubmitState } from '@/lib/source-control/review/comments/comment-body-submit-state'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { MentionOption } from '../page-types'
import { MentionTextarea } from '../mentions/textarea'

export function CommentReplyForm({
  commentId,
  autoFocus,
  focusRef,
  className,
  imageUploadAddress,
  placeholder,
  mentionOptions,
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
  mentionOptions: MentionOption[]
  onCancel: () => void
  onSubmit: (body: string) => Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const images = useGitHubImagePending()
  const {
    body,
    setBody,
    sending: submitting,
    send,
    discard
  } = useUnsentGitHubText(`reply:${commentId}`)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const mountedRef = useMountedRef()

  useEffect(() => {
    if (autoFocus) {
      textareaRef.current?.focus()
    }
  }, [autoFocus])
  useImperativeHandle(focusRef, () => () => focusTextareaAtEnd(textareaRef.current), [])

  const submit = useCallback(async () => {
    const bodyState = getCommentBodySubmitState(body)
    if (bodyState.status !== 'ready' || submitting || images.pendingRef.current) {
      return
    }
    try {
      // Raw draft: conversation replies keep leading indentation that opens a Markdown block.
      const sent = await send(() => onSubmit(body))
      // Keep the form open when it holds text typed after the send.
      if (sent && mountedRef.current) {
        onCancel()
      }
    } catch (error) {
      if (mountedRef.current) {
        toast.error(
          readIpcErrorDetail(error) ??
            translate('auto.components.PullRequestPage.5821aab360', 'Failed to post reply.')
        )
      }
    }
  }, [body, images.pendingRef, mountedRef, onCancel, onSubmit, send, submitting])
  const cancel = (): void => {
    discard()
    onCancel()
  }
  const field = useCommentField(body)

  return (
    <div className={cn('rounded-md border border-border/50 bg-background/60 p-2', className)}>
      {field.hint}
      <MentionTextarea
        fieldProps={field.props}
        imageUpload={{
          address: imageUploadAddress,
          onPending: images.onPending,
          enabled: !submitting
        }}
        textareaRef={textareaRef}
        value={body}
        onValueChange={setBody}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault()
            if (!submitting) {
              cancel()
            }
            return
          }
          if (isScreenSubmitShortcut(e)) {
            e.preventDefault()
            void submit()
          }
        }}
        placeholder={placeholder}
        rows={3}
        mentionOptions={mentionOptions}
        className="scrollbar-sleek min-h-20 w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 text-[13px] placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      />
      <div className="mt-2 flex justify-end gap-2">
        <Button variant="ghost" size="sm" disabled={submitting} onClick={cancel}>
          {t('auto.components.PullRequestPage.6591b1fa82', 'Cancel')}
        </Button>
        <Button
          size="sm"
          disabled={!field.canSubmit || submitting || images.pending}
          onClick={() => void submit()}
        >
          {submitting
            ? t('auto.components.PullRequestPage.894cfd884b', 'Posting…')
            : t('auto.components.PullRequestPage.f119e5f5ef', 'Reply')}
        </Button>
      </div>
    </div>
  )
}
