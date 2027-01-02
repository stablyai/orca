import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { ChevronDown, ChevronRight, CornerDownLeft, Pencil, Trash } from 'lucide-react'
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { getDiffCommentLineMetaLabel } from './diff-comment-line-meta-label'
import { useTranslate } from '@/i18n/use-translate'
import { formatUiRelativeTimeFromDate } from '@/i18n/relative-time-format'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { useActiveEditorTransientDraft } from './active-diff-comment-drafts'
import { DiffCommentQuote } from './DiffCommentQuote'
import {
  hasUnsentReviewText,
  useUnsentReviewText
} from '@/lib/source-control/review/comments/use-unsent-review-text'
import { takeInterruptedNoteEditCaret, trackNoteEditFocus } from './note-edit-focus'
import { fitNoteField, refitNoteField } from './note-field-height'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { gitHubEmojiMarkdown } from '@/components/github/github-emoji-shortcodes'

// Render note cards in per-zone React roots; keep persisted DiffComment names while UI says Note to distinguish PR review comments.

type Props = {
  /** Names the note across hosts and workspaces; its unsaved edit outlives this card. */
  editKey: string
  lineNumber: number
  startLine?: number
  label?: string | null
  quote?: string
  body: string
  sentAt?: number
  /** Set on GitHub review comments, whose body is Markdown; a note is plain text. */
  author?: string
  postedAt?: string
  url?: string
  bodyImageUrls?: Record<string, string>
  isResolved?: boolean
  onDelete?: () => void
  // Monaco zones do not auto-measure; notify the decorator when wrapping/growth needs a new heightInPx.
  onContentResize?: () => void
  observeRenderedSize?: boolean
  onSubmitEdit?: (body: string) => Promise<boolean>
  headerActions?: ReactNode
}

export function DiffCommentCard({
  editKey,
  lineNumber,
  startLine,
  label,
  quote,
  body,
  sentAt,
  author,
  postedAt,
  url,
  bodyImageUrls,
  isResolved,
  onDelete,
  onContentResize,
  observeRenderedSize,
  onSubmitEdit,
  headerActions
}: Props): React.JSX.Element {
  const t = useTranslate()
  // Zone cards live in separate React roots, so subscribe directly to language changes.
  useUiLanguageRevision()
  const resolved = isResolved === true
  const [prevResolved, setPrevResolved] = useState(resolved)
  const [isCollapsed, setIsCollapsed] = useState(resolved)
  if (prevResolved !== resolved) {
    setPrevResolved(resolved)
    setIsCollapsed(resolved)
  }
  const [startedEdit, setStartedEdit] = useState(false)
  const {
    body: unsentEdit,
    edited,
    sending: submitting,
    setBody: setUnsentEdit,
    send,
    discard: discardEdit
  } = useUnsentReviewText(editKey)
  const editing = startedEdit || edited
  const draft = edited ? unsentEdit : body
  const cardRef = useRef<HTMLDivElement | null>(null)
  useActiveEditorTransientDraft(editing, cardRef)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const startedEditRef = useRef(startedEdit)
  const wasEditingRef = useRef(false)
  const restoringEditRef = useRef(edited)
  const observesRenderedSize = observeRenderedSize === true && onContentResize !== undefined

  // Read the latest resize callback without rerunning edit layout; fresh parent arrows would move the caret to the end mid-edit.
  const onContentResizeRef = useRef(onContentResize)
  onContentResizeRef.current = onContentResize

  // Monaco shows a zone after its card mounts; until then the box has no height and takes no focus.
  const settleRestoredEdit = useCallback((): void => {
    const el = textareaRef.current
    if (!restoringEditRef.current || !el?.getClientRects().length) {
      return
    }
    restoringEditRef.current = false
    fitNoteField(el)
    const caret = takeInterruptedNoteEditCaret(editKey)
    if (caret && document.activeElement === document.body) {
      el.focus({ preventScroll: true })
      el.setSelectionRange(...caret)
    }
  }, [editKey])

  useLayoutEffect(() => {
    const card = cardRef.current
    if (!card || !observesRenderedSize) {
      return
    }
    onContentResizeRef.current?.()
    let frameId: number | null = null
    const notifyResize = (): void => {
      if (frameId !== null) {
        return
      }
      frameId = requestAnimationFrame(() => {
        frameId = null
        onContentResizeRef.current?.()
      })
    }
    if (typeof ResizeObserver === 'undefined') {
      return () => {
        if (frameId !== null) {
          cancelAnimationFrame(frameId)
        }
      }
    }
    // Initial Monaco estimates miss narrow-pane wrapping; observe actual card height in both diff layouts.
    const observer = new ResizeObserver(() => {
      settleRestoredEdit()
      refitNoteField(textareaRef.current)
      notifyResize()
    })
    observer.observe(card)
    return () => {
      observer.disconnect()
      if (frameId !== null) {
        cancelAnimationFrame(frameId)
      }
    }
  }, [observesRenderedSize, settleRestoredEdit])

  useLayoutEffect(() => {
    startedEditRef.current = startedEdit
  }, [startedEdit])

  // Notify Monaco immediately when a card mounts collapsed or toggles so its zone height stays tight.
  useLayoutEffect(() => {
    onContentResizeRef.current?.()
  }, [isCollapsed])

  // Measure the newly edited textarea before paint so its view zone cannot jump on the next frame.
  useLayoutEffect(() => {
    const wasEditing = wasEditingRef.current
    wasEditingRef.current = editing
    if (!editing) {
      // Measure after the body-only commit; async saves must not retain the textarea/footer height.
      if (wasEditing) {
        onContentResizeRef.current?.()
      }
      return
    }
    const el = textareaRef.current
    if (!el) {
      return
    }
    fitNoteField(el)
    if (startedEditRef.current) {
      takeInterruptedNoteEditCaret(editKey)
      el.focus()
      el.setSelectionRange(el.value.length, el.value.length)
    } else {
      settleRestoredEdit()
    }
    onContentResizeRef.current?.()
    const stopTracking = trackNoteEditFocus(el, editKey)
    return () => {
      stopTracking()
      // Saved, cancelled or unchanged: no edit is left to come back to.
      if (!hasUnsentReviewText(editKey)) {
        takeInterruptedNoteEditCaret(editKey)
      }
    }
  }, [editKey, editing, settleRestoredEdit])

  const handleCancel = (): void => {
    setStartedEdit(false)
    discardEdit()
  }

  const trimmedDraft = draft.trim()
  const canSubmit = edited && !submitting && trimmedDraft.length > 0 && trimmedDraft !== body
  const lineLabel =
    label === undefined ? getDiffCommentLineMetaLabel({ lineNumber, startLine }, t) : label
  const postedAgo = useNowSnapshot(
    60_000,
    () => (postedAt === undefined ? null : formatUiRelativeTimeFromDate(postedAt)),
    postedAt !== undefined
  )
  const metaText = [
    author || t('auto.components.diff.comments.DiffCommentCard.noteAuthorFallback', 'Note'),
    // Breaks before "line 52", never inside it.
    lineLabel?.replaceAll(' ', '\u00a0'),
    postedAgo ||
      (sentAt ? t('auto.components.diff.comments.DiffCommentCard.sentMeta', 'sent') : null)
  ]
    .filter(Boolean)
    .join(' ')

  const handleSubmit = async (): Promise<void> => {
    if (!canSubmit || !onSubmitEdit) {
      return
    }
    try {
      await send(() => onSubmitEdit(trimmedDraft))
    } catch (err) {
      // Catch rejected saves and retain the draft for retry; fire-and-forget callers cannot handle this rejection.
      console.error('Failed to submit diff comment edit:', err)
    }
  }

  return (
    <div ref={cardRef} className="orca-diff-comment-card">
      <div className="orca-diff-comment-content-col">
        {/* Header Row */}
        <div className="orca-diff-comment-header">
          {isResolved ? (
            <button
              type="button"
              className="orca-diff-comment-meta-group flex items-center gap-1 text-left hover:text-foreground cursor-pointer"
              aria-expanded={!isCollapsed}
              onClick={(ev) => {
                ev.preventDefault()
                ev.stopPropagation()
                setIsCollapsed((prev) => !prev)
              }}
            >
              {isCollapsed ? (
                <ChevronRight className="size-3 shrink-0" aria-hidden="true" />
              ) : (
                <ChevronDown className="size-3 shrink-0" aria-hidden="true" />
              )}
              <span>{metaText}</span>
              <span className="ml-1 rounded bg-muted px-1 py-0.5 text-[10px] font-medium leading-none text-muted-foreground">
                {t('auto.components.diff.comments.DiffCommentCard.resolved', 'Resolved')}
              </span>
            </button>
          ) : (
            <div className="orca-diff-comment-meta-group">{metaText}</div>
          )}

          {/* Action buttons pill (only shown if not editing; collapsed keeps only Open) */}
          {!editing && (!isCollapsed || Boolean(url)) && (
            <div
              className="orca-diff-comment-actions-pill"
              onMouseDown={(ev) => ev.stopPropagation()}
            >
              {!isCollapsed && headerActions}
              {!isCollapsed && headerActions && (url || onSubmitEdit || onDelete) && (
                <span className="orca-diff-comment-pill-divider" />
              )}
              {url && (
                <>
                  <button
                    type="button"
                    className="orca-diff-comment-pill-btn"
                    title={t(
                      'auto.components.diff.comments.DiffCommentCard.508ee678a5',
                      'Open in browser'
                    )}
                    aria-label={t(
                      'auto.components.diff.comments.DiffCommentCard.508ee678a5',
                      'Open in browser'
                    )}
                    onClick={(ev) => {
                      ev.preventDefault()
                      ev.stopPropagation()
                      openAppHttpLink(url, { event: ev })
                    }}
                  >
                    {t('auto.components.diff.comments.DiffCommentCard.6978871a3d', 'Open')}
                  </button>
                  {!isCollapsed && (onSubmitEdit || onDelete) && (
                    <span className="orca-diff-comment-pill-divider" />
                  )}
                </>
              )}
              {!isCollapsed && onSubmitEdit && (
                <>
                  <button
                    type="button"
                    className="orca-diff-comment-pill-btn"
                    title={t(
                      'auto.components.diff.comments.DiffCommentCard.cad3384faa',
                      'Edit note'
                    )}
                    aria-label={t(
                      'auto.components.diff.comments.DiffCommentCard.cad3384faa',
                      'Edit note'
                    )}
                    onClick={(ev) => {
                      ev.preventDefault()
                      ev.stopPropagation()
                      setStartedEdit(true)
                    }}
                  >
                    <Pencil className="size-3" />
                  </button>
                  {onDelete && <span className="orca-diff-comment-pill-divider" />}
                </>
              )}
              {!isCollapsed && onDelete && (
                <button
                  type="button"
                  className="orca-diff-comment-pill-btn orca-diff-comment-pill-btn-danger"
                  title={t(
                    'auto.components.diff.comments.DiffCommentCard.cce596969e',
                    'Delete note'
                  )}
                  aria-label={t(
                    'auto.components.diff.comments.DiffCommentCard.cce596969e',
                    'Delete note'
                  )}
                  onClick={(ev) => {
                    ev.preventDefault()
                    ev.stopPropagation()
                    onDelete()
                  }}
                >
                  <Trash className="size-3" />
                </button>
              )}
            </div>
          )}
        </div>

        {!isCollapsed && (
          <>
            {/* Quote Block */}
            <DiffCommentQuote quote={quote} />

            {/* Body or Edit Mode */}
            {editing ? (
              <div className="flex flex-col gap-2 mt-1">
                <ImeTextarea
                  ref={textareaRef}
                  aria-label={t(
                    'auto.components.diff.comments.DiffCommentCard.cad3384faa',
                    'Edit note'
                  )}
                  className="orca-diff-comment-popover-textarea"
                  value={draft}
                  readOnly={submitting}
                  onChange={(e) => {
                    setUnsentEdit(e.target.value)
                    // The typed text alone keeps the box open now, so a save closes it in every split.
                    setStartedEdit(false)
                    // Why: rich-review layout measures every note; skip it when this card stayed put.
                    if (fitNoteField(e.currentTarget)) {
                      onContentResizeRef.current?.()
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault()
                      if (submitting) {
                        return
                      }
                      handleCancel()
                      return
                    }
                    if (
                      e.key === 'Enter' &&
                      !e.nativeEvent.isComposing &&
                      !e.shiftKey &&
                      !e.altKey
                    ) {
                      e.preventDefault()
                      if (!canSubmit) {
                        return
                      }
                      void handleSubmit()
                    }
                  }}
                  rows={3}
                />
                <div className="orca-diff-comment-popover-footer">
                  <Button variant="ghost" size="sm" onClick={handleCancel} disabled={submitting}>
                    {t('auto.components.diff.comments.DiffCommentCard.0203bed775', 'Cancel')}
                  </Button>
                  <Button
                    size="sm"
                    onClick={() => void handleSubmit()}
                    disabled={!canSubmit}
                    title={
                      submitting
                        ? t('auto.components.diff.comments.DiffCommentCard.bb0a55f856', 'Saving…')
                        : undefined
                    }
                  >
                    {t('auto.components.diff.comments.DiffCommentCard.109a791e7b', 'Save')}
                    <CornerDownLeft className="ml-1 size-3 opacity-70" />
                  </Button>
                </div>
              </div>
            ) : author === undefined ? (
              <div className="orca-diff-comment-body">{body}</div>
            ) : (
              <CommentMarkdown
                content={body}
                bodyImageUrls={bodyImageUrls}
                variant="document"
                extension={gitHubEmojiMarkdown}
                className="min-w-0 max-w-full overflow-hidden break-words text-[13px] leading-relaxed [&_a]:break-all [&_code]:break-words [&_pre]:max-w-full"
              />
            )}
          </>
        )}
      </div>
    </div>
  )
}
