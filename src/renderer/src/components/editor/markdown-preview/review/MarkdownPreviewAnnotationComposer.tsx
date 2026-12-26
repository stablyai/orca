import type { DiffCommentOwner } from '@/store/slices/diff-comments/diff-comment-owner'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { useCallback, useEffect, useRef, useState } from 'react'
import { CornerDownLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import {
  formatMarkdownReviewNotes,
  type MarkdownReviewNote
} from '@/lib/editor/markdown/review-notes/markdown-review-notes'
import { installOpenDraftAddReviewNoteGuard } from '../../commands/editor-shortcuts'
import { useActiveEditorTransientDraft } from '../../../diff-comments/active-diff-comment-drafts'
import { DiffCommentQuote } from '../../../diff-comments/DiffCommentQuote'
import { NotesSendMenu } from '../../review-note-delivery/NotesSendMenu'
import { runWithFinally } from '@/lib/run-with-finally'

export function MarkdownPreviewSingleNoteSendMenu({
  owner,
  worktreeId,
  filePath,
  content,
  note,
  modeSlot,
  onDelivered
}: {
  owner: DiffCommentOwner | null
  worktreeId: string
  filePath: string
  content: string
  note: MarkdownReviewNote
  modeSlot: string
  onDelivered: (notes: readonly MarkdownReviewNote[]) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <NotesSendMenu
      owner={owner}
      worktreeId={worktreeId}
      groupId={worktreeId}
      modeIdParts={['markdown-notes', worktreeId, filePath, modeSlot, note.id]}
      scopes={[
        {
          id: 'note',
          label: t('auto.components.editor.MarkdownPreview.f37b98999e', 'This note'),
          notes: note.sentAt ? [] : [note],
          formatPrompt: (notes, includeExcerpts) =>
            formatMarkdownReviewNotes(notes, content, includeExcerpts)
        }
      ]}
      targetModeLabel={t('auto.components.editor.NotesSendMenu.thisNote', 'This note')}
      triggerClassName="orca-diff-comment-pill-btn"
      disabledTooltip={t(
        'auto.components.editor.NotesSendMenu.noteAlreadySent',
        'Note already sent'
      )}
      onDelivered={onDelivered}
    />
  )
}

export function MarkdownPreviewAnnotationComposer({
  quote,
  onCancel,
  onSubmit
}: {
  lineNumber: number
  startLine?: number
  quote?: string
  onCancel: () => void
  onSubmit: (body: string) => Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const [body, setBody] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const mountedRef = useMountedRef()
  const composerRef = useRef<HTMLDivElement | null>(null)
  useActiveEditorTransientDraft(true, composerRef)

  useEffect(() => {
    const composer = composerRef.current
    if (!composer) {
      return
    }
    return installOpenDraftAddReviewNoteGuard(composer)
  }, [])

  const focusTextareaRef = useCallback((textarea: HTMLTextAreaElement | null): void => {
    textarea?.focus()
  }, [])

  const trimmed = body.trim()

  const submit = async (): Promise<void> => {
    if (submitting || !trimmed) {
      return
    }
    setSubmitting(true)
    await runWithFinally(
      async () => {
        const ok = await onSubmit(trimmed)
        if (!mountedRef.current) {
          return
        }
        if (ok) {
          setBody('')
        }
      },
      () => {
        if (mountedRef.current) {
          setSubmitting(false)
        }
      }
    )
  }

  return (
    <div
      ref={composerRef}
      className="markdown-annotation-composer"
      onClick={(event) => event.stopPropagation()}
    >
      <div className="orca-diff-comment-popover-label">
        {t('auto.components.editor.MarkdownPreview.b1bfc04034', 'Selected text')}
      </div>
      <DiffCommentQuote quote={quote} />
      <ImeTextarea
        ref={focusTextareaRef}
        className="orca-diff-comment-popover-textarea"
        placeholder={t('auto.components.editor.MarkdownPreview.d737791433', 'Add note for the AI')}
        value={body}
        readOnly={submitting}
        onChange={(event) => {
          setBody(event.target.value)
          const el = event.currentTarget
          el.style.height = 'auto'
          el.style.height = `${Math.min(el.scrollHeight, 240)}px`
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            if (submitting) {
              return
            }
            onCancel()
            return
          }
          if (
            event.key === 'Enter' &&
            !event.nativeEvent.isComposing &&
            !event.shiftKey &&
            !event.altKey
          ) {
            event.preventDefault()
            void submit()
          }
        }}
        rows={3}
      />
      <div className="orca-diff-comment-popover-footer">
        <Button variant="ghost" size="sm" onClick={onCancel} disabled={submitting}>
          {t('auto.components.editor.MarkdownPreview.e4683f70c4', 'Cancel')}
        </Button>
        <Button size="sm" onClick={() => void submit()} disabled={submitting || !trimmed}>
          {submitting
            ? t('auto.components.editor.MarkdownPreview.d652c87c91', 'Saving…')
            : t('auto.components.editor.MarkdownPreview.13f94d760c', 'Add note')}
          {!submitting && <CornerDownLeft className="ml-1 size-3 opacity-70" />}
        </Button>
      </div>
    </div>
  )
}
