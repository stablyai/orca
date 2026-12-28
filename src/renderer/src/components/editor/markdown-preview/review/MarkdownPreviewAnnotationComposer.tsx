import type { DiffCommentOwner } from '@/store/slices/diff-comments/diff-comment-owner'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { CornerDownLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import {
  formatMarkdownReviewNotes,
  type MarkdownReviewNote
} from '@/lib/editor/markdown/review-notes/markdown-review-notes'
import { installOpenDraftAddReviewNoteGuard } from '../../commands/editor-shortcuts'
import { useActiveEditorTransientDraft } from '../../../diff-comments/active-diff-comment-drafts'
import { DiffCommentQuote } from '../../../diff-comments/DiffCommentQuote'
import { NotesSendMenu } from '../../review-note-delivery/NotesSendMenu'
import { useUnsentReviewText } from '@/lib/source-control/review/comments/use-unsent-review-text'
import type { MarkdownPreviewAnnotationQuote } from './markdown-preview-block-model'
import {
  takeInterruptedNoteEditCaret,
  trackNoteEditFocus
} from '../../../diff-comments/note-edit-focus'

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

function resizeToText(textarea: HTMLTextAreaElement): void {
  textarea.style.height = 'auto'
  textarea.style.height = `${Math.min(textarea.scrollHeight, 240)}px`
}

export function MarkdownPreviewAnnotationComposer({
  textKey,
  takesFocusRef,
  quote,
  blockQuote,
  onBlockQuoteShown,
  onCancel,
  onSubmit
}: {
  /** Names the preview; the text outlives this box, which moves with its block. */
  textKey: string
  /** True until the box the user just opened has taken the focus. */
  takesFocusRef: RefObject<boolean>
  lineNumber: number
  startLine?: number
  quote?: string
  /** The rendered quote of the block holding the box. */
  blockQuote?: MarkdownPreviewAnnotationQuote
  /** Left out while the box sits at a block it is not about. */
  onBlockQuoteShown?: (quote: MarkdownPreviewAnnotationQuote | undefined) => void
  onCancel: () => void
  onSubmit: (body: string) => Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const { body, setBody, sending: submitting, send, discard } = useUnsentReviewText(textKey)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const composerRef = useRef<HTMLDivElement | null>(null)
  useActiveEditorTransientDraft(true, composerRef)

  useEffect(() => {
    const composer = composerRef.current
    if (!composer) {
      return
    }
    return installOpenDraftAddReviewNoteGuard(composer)
  }, [])

  useLayoutEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) {
      return
    }
    resizeToText(textarea)
    const caret = takeInterruptedNoteEditCaret(textKey)
    if (takesFocusRef.current) {
      takesFocusRef.current = false
      textarea.focus()
    } else if (caret && document.activeElement === document.body) {
      textarea.focus({ preventScroll: true })
      textarea.setSelectionRange(...caret)
    }
    return trackNoteEditFocus(textarea, textKey)
  }, [takesFocusRef, textKey])

  useLayoutEffect(() => {
    onBlockQuoteShown?.(blockQuote)
  }, [blockQuote, onBlockQuoteShown])

  // A box reopened while its note was being saved closes once that note is in.
  const wasSubmittingRef = useRef(submitting)
  useEffect(() => {
    if (wasSubmittingRef.current && !submitting && !body) {
      onCancel()
    }
    wasSubmittingRef.current = submitting
  }, [body, onCancel, submitting])

  const trimmed = body.trim()

  const submit = async (): Promise<void> => {
    if (submitting || !trimmed) {
      return
    }
    await send(() => onSubmit(trimmed))
  }

  const cancel = (): void => {
    discard()
    onCancel()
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
        ref={textareaRef}
        className="orca-diff-comment-popover-textarea"
        placeholder={t('auto.components.editor.MarkdownPreview.d737791433', 'Add note for the AI')}
        value={body}
        readOnly={submitting}
        onChange={(event) => {
          setBody(event.target.value)
          resizeToText(event.currentTarget)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            if (submitting) {
              return
            }
            cancel()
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
        <Button variant="ghost" size="sm" onClick={cancel} disabled={submitting}>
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
