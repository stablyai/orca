import { useRef, useState, type RefObject } from 'react'
import { toast } from 'sonner'
import { ArrowUp, LoaderCircle, TriangleAlert } from 'lucide-react'
import { useActiveEditorTransientDraft } from '@/components/diff-comments/active-diff-comment-drafts'
import { GitHubImageTextarea } from '@/components/github/GitHubImageTextarea'
import {
  useGitHubImagePending,
  type GitHubImageIntake
} from '@/components/github/use-github-image-uploads'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { hasBoundedCommentBodyText } from '@/lib/source-control/review/comments/comment-body-submit-state'
import { commentBodyKeepingBlockIndent } from '@/lib/source-control/review/comments/pr-comment-conversation-reply-body'
import { useUnsentReviewText } from '@/lib/source-control/review/comments/use-unsent-review-text'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { RightPanelCommentSubmitResult } from '../comments/right-panel-comment-composer'

/** Keeps its button's width while the spinner covers the words. */
export function BusyLabel(props: { busy: boolean; children: React.ReactNode }): React.JSX.Element {
  return (
    <span className="relative inline-grid place-items-center">
      <span className={props.busy ? 'opacity-0' : undefined}>{props.children}</span>
      {props.busy ? <LoaderCircle className="absolute size-3.5 animate-spin" /> : null}
    </span>
  )
}

export function ReviewTextBox(props: {
  /** Shut, it still shows while it holds unsent text. */
  open: boolean
  textareaRef?: RefObject<HTMLTextAreaElement | null>
  avatar?: React.ReactNode
  draftKey: string
  original?: string
  imageUploadAddress?: GitHubImageIntake['address']
  disabledReason?: string
  autoFocus: boolean
  onSend: (body: string) => Promise<RightPanelCommentSubmitResult | boolean>
  onClose: (heldFocus: boolean) => void
}): React.JSX.Element | null {
  const { draftKey, original, imageUploadAddress, disabledReason, autoFocus } = props
  const boxRef = useRef<HTMLDivElement>(null)
  const ownRef = useRef<HTMLTextAreaElement>(null)
  const textareaRef = props.textareaRef ?? ownRef
  const t = useTranslate()
  const { sending, ...draft } = useUnsentReviewText(draftKey)
  const images = useGitHubImagePending()
  const [error, setError] = useState<string | null>(null)
  const editing = original !== undefined
  const text = draft.edited ? draft.body : (original ?? '')
  const label = editing
    ? t('auto.components.github.project.slug.dialog.Comments.editCommentLabel', 'Edit comment')
    : t('auto.components.right.sidebar.checks.panel.content.c1f6fc006a', 'Reply')
  const failedText = editing
    ? t('pullRequestSidebar.couldNotSaveComment', "Couldn't save comment")
    : t('auto.components.PullRequestPage.5821aab360', 'Failed to post reply.')
  const hasText = hasBoundedCommentBodyText(text)
  const off = Boolean(disabledReason)
  useActiveEditorTransientDraft(draft.body.trim().length > 0 || images.pending, textareaRef)
  const leaveBlank = (): void => {
    // Switching windows blurs the box but leaves it the active element.
    if (!editing && !text.trim() && document.activeElement !== textareaRef.current) {
      setError(null)
      draft.discardBlank()
      props.onClose(false)
    }
  }
  const onPending = (pending: boolean): void => {
    const ended = images.pendingRef.current && !pending
    images.onPending(pending)
    draft.setUploading(pending)
    // A failed upload must not leave an empty box behind, nor close one being typed in.
    if (ended) {
      leaveBlank()
    }
  }
  const close = (): void => props.onClose(boxRef.current?.contains(document.activeElement) ?? false)
  const cancel = (): void => {
    close()
    draft.discard()
  }
  const submit = async (): Promise<void> => {
    if (!hasText || sending || off || images.pendingRef.current) {
      return
    }
    const body = editing ? commentBodyKeepingBlockIndent(text) : text
    if (editing && body === commentBodyKeepingBlockIndent(original)) {
      cancel()
      return
    }
    const field = textareaRef.current
    const fail = (reason: string): void => {
      setError(reason)
      // Folding the card or leaving while it sends takes away the box that would say why.
      if (!field?.checkVisibility()) {
        toast.error(reason)
      }
    }
    setError(null)
    try {
      await draft.send(async () => {
        const answer = await props.onSend(body)
        if (answer === true || (answer !== false && answer.ok)) {
          // Before the sent text is dropped, which can already take the box away.
          close()
          return true
        }
        fail(answer === false ? failedText : codeHostErrorText(answer))
        return false
      })
    } catch (failure) {
      fail(readIpcErrorDetail(failure) ?? failedText)
    }
  }
  const submitFromButton = (): void => {
    // The pressed button is about to be disabled or removed, which would drop the focus.
    textareaRef.current?.focus({ preventScroll: true })
    void submit()
  }
  if (!props.open && !draft.edited) {
    return null
  }
  return (
    <div ref={boxRef} className="flex items-start gap-2">
      {props.avatar}
      <div className="min-w-0 flex-1">
        <div className="relative">
          <Tooltip open={off ? undefined : false}>
            <TooltipTrigger asChild>
              <GitHubImageTextarea
                ref={textareaRef}
                autoFocus={autoFocus}
                variant="reading"
                rows={editing ? 4 : 1}
                aria-label={label}
                aria-disabled={off}
                aria-invalid={Boolean(error)}
                placeholder={editing ? label : t('pullRequestSidebar.replyPlaceholder', 'Reply…')}
                // Read-only, not disabled: focus stays while sending, and the reason opens from the keyboard.
                readOnly={sending || off}
                value={text}
                onValueChange={draft.setBody}
                imageUpload={
                  imageUploadAddress && {
                    address: imageUploadAddress,
                    onPending,
                    enabled: !sending && !off
                  }
                }
                onBlur={leaveBlank}
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && !isImeCompositionKeyDown(event)) {
                    event.stopPropagation()
                    if (!editing) {
                      event.currentTarget.blur()
                    } else if (!sending) {
                      cancel()
                    }
                  } else if (isScreenSubmitShortcut(event)) {
                    event.preventDefault()
                    if (!event.repeat) {
                      void submit()
                    }
                  }
                }}
                className={cn(
                  'bg-background',
                  !editing &&
                    'field-sizing-content max-h-44 min-h-8.5 resize-none py-1.5 pr-9 leading-5'
                )}
              />
            </TooltipTrigger>
            <TooltipContent className="max-w-72">{disabledReason}</TooltipContent>
          </Tooltip>
          {!editing && hasText && !off ? (
            <Button
              type="button"
              size="icon-xs"
              title={label}
              aria-label={label}
              aria-disabled={sending || images.pending}
              className="absolute right-1 bottom-1"
              onClick={submitFromButton}
            >
              <BusyLabel busy={sending}>
                <ArrowUp className="size-4" />
              </BusyLabel>
            </Button>
          ) : null}
        </div>
        {error ? (
          <p role="alert" className="mt-2 flex items-start gap-2 text-[13px] leading-5">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
            <span className="min-w-0 wrap-anywhere">{error}</span>
          </p>
        ) : null}
        {editing ? (
          <div className="mt-2 flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sidebar-form"
              disabled={sending}
              onClick={cancel}
            >
              {t('common.cancel', 'Cancel')}
            </Button>
            <Button
              type="button"
              size="sidebar-form"
              disabled={sending || images.pending || !hasText}
              onClick={submitFromButton}
            >
              <BusyLabel busy={sending}>{t('common.save', 'Save')}</BusyLabel>
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  )
}
