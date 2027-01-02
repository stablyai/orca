import { useCommentField } from '@/components/diff-comments/use-comment-field'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { CornerDownLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useMountedRef } from '@/hooks/useMountedRef'
import { typingFocusTarget } from '@/components/languages/focus-return'
import { focusAtEnd } from '@/lib/text-input/focus/editable-target'
import { getCommentBodySubmitState } from '@/lib/source-control/review/comments/comment-body-submit-state'
import { useTranslate } from '@/i18n/use-translate'
import { installOpenDraftAddReviewNoteGuard } from '../editor/commands/editor-shortcuts'
import { resolveDiffCommentPopoverTop } from './diff-comment-popover-position'
import { EDITOR_PARK_SCOPE_ATTR, useActiveEditorTransientDraft } from './active-diff-comment-drafts'
import { DiffCommentQuote } from './DiffCommentQuote'

// Why: a DOM sibling overlay rather than a Monaco content widget, so it can own a React auto-resizing textarea.

type Props = {
  lineNumber: number
  startLine?: number
  top: number
  left?: number
  // Anchor line height, used to flip the popover above the line near the viewport bottom; 0 for non-Monaco callers.
  lineHeight?: number
  title?: string
  quote?: string
  placeholder?: string
  submitLabel?: string
  submittingLabel?: string
  /** Text a box that comes back after its view left starts with. */
  initialBody?: string
  /** That text was being typed when its view left. */
  takesFocusBack?: boolean
  /** Every change, so the owner of the box can keep the text when the view leaves. */
  onBodyChange?: (body: string) => void
  onCancel: () => void
  onSubmit: (body: string) => Promise<void>
}

function hasDraftText(body: string): boolean {
  return /\S/u.test(body)
}

function autoResize(el: HTMLTextAreaElement): void {
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 240)}px`
}

export function DiffCommentPopover({
  lineNumber,
  startLine,
  top,
  left,
  lineHeight = 0,
  title,
  quote,
  placeholder: placeholderOverride,
  submitLabel: submitLabelOverride,
  submittingLabel: submittingLabelOverride,
  initialBody = '',
  takesFocusBack = false,
  onBodyChange,
  onCancel,
  onSubmit
}: Props): React.JSX.Element {
  const t = useTranslate()
  const placeholder =
    placeholderOverride ??
    t('auto.components.diff.comments.DiffCommentPopover.f6c449191e', 'Add note for the AI')
  const submitLabel =
    submitLabelOverride ??
    t('auto.components.diff.comments.DiffCommentPopover.5fa4bfebaa', 'Add note')
  const submittingLabel =
    submittingLabelOverride ??
    t('auto.components.diff.comments.DiffCommentCard.bb0a55f856', 'Saving…')
  const [body, setBody] = useState(initialBody)
  // Why: mirror the draft into a ref so the mousedown listener reads it fresh without re-registering each keystroke.
  const bodyRef = useRef(body)
  bodyRef.current = body
  // Why: block duplicate note rows from double-click/Enter during the async submit; state (not a ref) so the button shows in-flight.
  const [submitting, setSubmitting] = useState(false)
  const mountedRef = useMountedRef()
  const popoverRef = useRef<HTMLDivElement | null>(null)
  useActiveEditorTransientDraft(true, popoverRef)
  // Why: keep onCancel in a ref so the mousedown listener reads it fresh without re-attaching when parents pass a new callback each render.
  const onCancelRef = useRef(onCancel)
  onCancelRef.current = onCancel
  const labelId = useId()
  // Why: seed at `top` for a correct first paint when there's room below; the layout effect flips it above the line if clipped.
  const [resolvedTop, setResolvedTop] = useState(top)

  // Why: mirror `top` into a ref so the measure callback stays stable and the ResizeObserver isn't re-mounted each scroll frame.
  const topRef = useRef(top)
  topRef.current = top
  const lineHeightRef = useRef(lineHeight)
  lineHeightRef.current = lineHeight

  const measureResolvedTop = useCallback((): void => {
    const popover = popoverRef.current
    const container = popover?.parentElement
    if (!popover || !container) {
      setResolvedTop(topRef.current)
      return
    }
    setResolvedTop(
      resolveDiffCommentPopoverTop({
        belowTop: topRef.current,
        lineHeight: lineHeightRef.current,
        popoverHeight: popover.offsetHeight,
        viewportHeight: container.clientHeight
      })
    )
  }, [])

  // Why: re-resolve placement before paint when the anchor moves (scroll, font zoom) so flip/clamp tracks without flicker.
  useLayoutEffect(() => {
    measureResolvedTop()
  }, [top, lineHeight, measureResolvedTop])

  // Why: observe textarea auto-grow and pane resize so a growing draft re-resolves and never clips at the bottom.
  useEffect(() => {
    const popover = popoverRef.current
    const container = popover?.parentElement
    if (!popover || !container || typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(() => measureResolvedTop())
    observer.observe(popover)
    observer.observe(container)
    return () => observer.disconnect()
  }, [measureResolvedTop])

  // Why: a box that comes back with text must not pull the focus from where the user is typing now. Its own
  // document doesn't count: that took the focus because the box was not there yet.
  const focusTextareaRef = useCallback(
    (textarea: HTMLTextAreaElement | null): void => {
      if (!textarea?.value) {
        textarea?.focus()
        return
      }
      autoResize(textarea)
      const typingIn = typingFocusTarget()
      const editor = textarea.closest(`[${EDITOR_PARK_SCOPE_ATTR}]`)
      if (takesFocusBack && (!typingIn || editor?.contains(typingIn))) {
        focusAtEnd(textarea, { preventScroll: true })
      }
    },
    [takesFocusBack]
  )

  // Why: consume the add-review-note chord on the popover subtree, not window, so a repeat chord doesn't remount the draft.
  useEffect(() => {
    const popover = popoverRef.current
    if (!popover) {
      return
    }
    return installOpenDraftAddReviewNoteGuard(popover)
  }, [])

  // Why: Monaco's editor doesn't bubble React clicks up, so detect outside-clicks with a document-level mousedown listener.
  useEffect(() => {
    const onDocumentMouseDown = (ev: MouseEvent): void => {
      if (!popoverRef.current) {
        return
      }
      if (popoverRef.current.contains(ev.target as Node)) {
        return
      }
      // Why: soft dismiss — keep any non-whitespace draft even when submit's bounded scanner would reject it as too large.
      if (hasDraftText(bodyRef.current)) {
        return
      }
      onCancelRef.current()
    }
    document.addEventListener('mousedown', onDocumentMouseDown)
    return () => {
      document.removeEventListener('mousedown', onDocumentMouseDown)
    }
  }, [])

  const handleSubmit = async (): Promise<void> => {
    if (submitting) {
      return
    }
    const bodyState = getCommentBodySubmitState(body)
    if (bodyState.status !== 'ready') {
      return
    }
    setSubmitting(true)
    try {
      await onSubmit(bodyState.body)
    } finally {
      if (mountedRef.current) {
        setSubmitting(false)
      }
    }
  }
  const field = useCommentField(body)

  return (
    <div
      ref={popoverRef}
      className="orca-diff-comment-popover"
      style={{ top: `${resolvedTop}px`, ...(left == null ? {} : { left: `${left}px` }) }}
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelId}
      onMouseDown={(ev) => ev.stopPropagation()}
      onClick={(ev) => ev.stopPropagation()}
    >
      {/* Content */}
      <div className="orca-diff-comment-content-col" style={{ gap: '8px' }}>
        <div id={labelId} className="orca-diff-comment-popover-label">
          {title ??
            (startLine && startLine !== lineNumber
              ? t(
                  'auto.components.diff.comments.DiffCommentPopover.c845170b3b',
                  'Lines {{value0}}-{{value1}}',
                  { value0: startLine, value1: lineNumber }
                )
              : t(
                  'auto.components.diff.comments.DiffCommentPopover.e05063cfc1',
                  'Line {{value0}}',
                  { value0: lineNumber }
                ))}
        </div>
        <DiffCommentQuote quote={quote} />
        <ImeTextarea
          {...field.props}
          ref={focusTextareaRef}
          className="orca-diff-comment-popover-textarea"
          placeholder={placeholder}
          value={body}
          readOnly={submitting}
          onChange={(e) => {
            setBody(e.target.value)
            onBodyChange?.(e.target.value)
            autoResize(e.currentTarget)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault()
              if (submitting) {
                return
              }
              onCancel()
              return
            }
            // Why: Shift+Enter inserts a newline; skip isComposing so IME composition Enter doesn't submit a half-typed CJK note.
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && !e.shiftKey && !e.altKey) {
              e.preventDefault()
              // Why: an Enter still held from opening the tab must not save the note that got the focus back.
              if (submitting || e.repeat) {
                return
              }
              void handleSubmit()
            }
          }}
          rows={3}
        />
        {field.hint}
        <div className="orca-diff-comment-popover-footer">
          <Button variant="ghost" size="sm" onClick={onCancel} disabled={submitting}>
            {t('auto.components.diff.comments.DiffCommentPopover.2b3ce6d394', 'Cancel')}
          </Button>
          <Button size="sm" onClick={handleSubmit} disabled={submitting || !field.canSubmit}>
            {submitting ? submittingLabel : submitLabel}
            {!submitting && <CornerDownLeft className="ml-1 size-3 opacity-70" />}
          </Button>
        </div>
      </div>
    </div>
  )
}
