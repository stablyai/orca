import { useGitHubTextareaImages } from '@/components/github/use-github-textarea-images'
import { useGitHubImagePending } from '@/components/github/use-github-image-uploads'
import type { GitHubImageIntake } from '@/components/github/use-github-image-uploads'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { CornerDownLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import {
  getCommentBodySubmitState,
  hasBoundedCommentBodyText
} from '@/lib/source-control/review/comments/comment-body-submit-state'
import { toast } from 'sonner'
import { FAILED_DRAFT_TOAST_ACTION_CLASS } from './diff-comment-draft-submit'
import { installOpenDraftAddReviewNoteGuard } from '../editor/commands/editor-shortcuts'
import type { FactoryDraftTarget, FactoryTargets } from './diff-comment-factory-target'

// '@' cannot appear in an agent name, so this never collides with a real target.
const NOTE_TARGET = '@note'

export type DiffCommentDraftCardProps = {
  lineNumber: number
  startLine?: number
  imageUploadAddress?: GitHubImageIntake['address']
  placeholder?: string
  submitLabel?: string
  submittingLabel?: string
  initialBody?: string
  onBodyChange?: (body: string) => void
  onCancel: () => void
  onSubmit: (body: string, target?: FactoryDraftTarget) => Promise<boolean>
  loadTargets?: () => Promise<FactoryTargets | null>
  onContentResize?: () => void
}

function resizeDraftTextarea(textarea: HTMLTextAreaElement): boolean {
  const previousHeight = textarea.style.height
  textarea.style.height = 'auto'
  textarea.style.height = `${Math.min(Math.max(textarea.scrollHeight, 60), 240)}px`
  return textarea.style.height !== previousHeight
}

export function DiffCommentDraftCard({
  lineNumber,
  startLine,
  imageUploadAddress,
  placeholder,
  submitLabel,
  submittingLabel,
  onCancel,
  onSubmit,
  loadTargets,
  onContentResize,
  initialBody = '',
  onBodyChange
}: DiffCommentDraftCardProps): React.JSX.Element {
  const t = useTranslate()
  const [body, setBody] = useState(initialBody)
  const bodyRef = useRef(body)
  const [submitting, setSubmitting] = useState(false)
  const imagePending = useGitHubImagePending()
  const mountedRef = useMountedRef()
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const images = useGitHubTextareaImages(
    textareaRef,
    body,
    (next) => {
      setBody(next)
      onBodyChange?.(next)
    },
    {
      address: imageUploadAddress,
      onPending: imagePending.onPending,
      enabled: !!imageUploadAddress && !submitting
    }
  )
  const cardRef = useRef<HTMLDivElement | null>(null)
  const onContentResizeRef = useRef(onContentResize)

  useEffect(() => {
    bodyRef.current = body
  }, [body])

  useEffect(() => {
    onContentResizeRef.current = onContentResize
  }, [onContentResize])

  const [factory, setFactory] = useState<FactoryTargets | null>(null)
  const [targetName, setTargetName] = useState(NOTE_TARGET)
  const loadTargetsRef = useRef(loadTargets)
  useEffect(() => {
    void loadTargetsRef.current?.().then((loaded) => {
      if (mountedRef.current) {
        setFactory(loaded)
      }
    })
  }, [mountedRef])
  const sendTarget =
    factory && targetName !== NOTE_TARGET
      ? { name: targetName, ticketId: factory.ticketId }
      : undefined
  const idleLabel = sendTarget
    ? t(
        'auto.components.diff.comments.DiffCommentPopover.sendToFactoryAgent',
        'Send to Factory Agent'
      )
    : (submitLabel ?? t('auto.components.diff.comments.DiffCommentPopover.5fa4bfebaa', 'Add note'))
  const busyLabel = sendTarget
    ? t('auto.components.diff.comments.DiffCommentPopover.sendingToFactoryAgent', 'Sending...')
    : (submittingLabel ??
      t('auto.components.diff.comments.DiffCommentPopover.5e9b3d0c2e', 'Adding...'))

  const labelId = useId()
  const headerLabel =
    startLine && startLine !== lineNumber
      ? t(
          'auto.components.diff.comments.DiffCommentPopover.c845170b3b',
          'Lines {{value0}}-{{value1}}',
          { value0: startLine, value1: lineNumber }
        )
      : t('auto.components.diff.comments.DiffCommentPopover.e05063cfc1', 'Line {{value0}}', {
          value0: lineNumber
        })

  const { attachDrop } = images
  const hasImageUpload = !!imageUploadAddress
  const setTextareaRef = useCallback(
    (textarea: HTMLTextAreaElement | null): void => {
      if (hasImageUpload) {
        attachDrop(textarea)
      } else {
        textareaRef.current = textarea
      }
    },
    [attachDrop, hasImageUpload]
  )

  useLayoutEffect(() => {
    const card = cardRef.current
    if (!card || !onContentResizeRef.current) {
      return
    }
    const textarea = textareaRef.current
    if (textarea) {
      resizeDraftTextarea(textarea)
    }
    onContentResizeRef.current()
    if (typeof ResizeObserver === 'undefined') {
      return
    }
    const observer = new ResizeObserver(() => {
      onContentResizeRef.current?.()
    })
    observer.observe(card)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const card = cardRef.current
    if (!card) {
      return
    }
    return installOpenDraftAddReviewNoteGuard(card)
  }, [])

  useEffect(() => {
    const onDocumentMouseDown = (event: MouseEvent): void => {
      const card = cardRef.current
      const target = event.target
      if (!card || (target instanceof Node && card.contains(target))) {
        return
      }
      // Canceling an empty successor would promote the failed draft before the toast click.
      if (target instanceof Element && target.closest(`.${FAILED_DRAFT_TOAST_ACTION_CLASS}`)) {
        return
      }
      // Pending image markers aren't part of the draft body yet.
      if (imagePending.pendingRef.current || /\S/u.test(bodyRef.current)) {
        return
      }
      onCancel()
    }
    document.addEventListener('mousedown', onDocumentMouseDown)
    return () => document.removeEventListener('mousedown', onDocumentMouseDown)
  }, [imagePending.pendingRef, onCancel])

  const handleSubmit = async (queue = false): Promise<void> => {
    if (submitting || imagePending.pendingRef.current) {
      return
    }
    const bodyState = getCommentBodySubmitState(body)
    if (bodyState.status === 'empty') {
      return
    }
    if (bodyState.status === 'too-large-leading-whitespace') {
      toast.error(
        t(
          'auto.components.diff.comments.DiffCommentPopover.commentTooLarge',
          'Comment is too large to submit safely.'
        )
      )
      return
    }
    // Park focus before disabling the button; the zone restores Monaco focus only while its card owns focus.
    textareaRef.current?.focus()
    setSubmitting(true)
    try {
      const result = await onSubmit(bodyState.body, sendTarget && { ...sendTarget, queue })
      if (result === false && mountedRef.current) {
        setSubmitting(false)
      }
    } catch (err) {
      console.error('Failed to submit diff comment draft:', err)
      // A rejected save never reaches the caller's own failure toast, so report it here.
      toast.error(t('auto.components.editor.diffCommentSaveFailed', 'Failed to save comment'))
      if (mountedRef.current) {
        setSubmitting(false)
      }
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    e.stopPropagation()

    if (e.key === 'Escape') {
      e.preventDefault()
      if (submitting) {
        return
      }
      onCancel()
      return
    }

    const isEnter = e.key === 'Enter' && !e.nativeEvent.isComposing && !e.altKey
    const isCmdOrCtrl = e.metaKey || e.ctrlKey
    // Plain Shift+Enter inserts a newline; Cmd/Ctrl+Enter submits even with Shift.
    if (isEnter && (isCmdOrCtrl || !e.shiftKey)) {
      e.preventDefault()
      if (submitting) {
        return
      }
      void handleSubmit()
    }
  }

  const canSubmit = !imagePending.pending && !submitting && hasBoundedCommentBodyText(body)

  return (
    <div
      ref={cardRef}
      className="orca-diff-comment-popover orca-diff-comment-draft-card"
      role="region"
      aria-labelledby={labelId}
      onMouseDown={(ev) => ev.stopPropagation()}
      onClick={(ev) => ev.stopPropagation()}
    >
      <div className="orca-diff-comment-content-col gap-2">
        <div id={labelId} className="orca-diff-comment-popover-label">
          {headerLabel}
        </div>

        {/* Textarea */}
        <ImeTextarea
          ref={setTextareaRef}
          readOnly={submitting}
          className="orca-diff-comment-popover-textarea"
          placeholder={
            placeholder ??
            t('auto.components.diff.comments.DiffCommentPopover.f6c449191e', 'Add note for the AI')
          }
          value={images.value}
          onPaste={images.onPaste}
          onBeforeInput={images.onBeforeInput}
          rows={3}
          onChange={(e) => {
            images.change(e.target.value)
            if (resizeDraftTextarea(e.currentTarget)) {
              onContentResizeRef.current?.()
            }
          }}
          onKeyDown={handleKeyDown}
        />

        {factory && (
          // Inline rather than a dropdown: a portal click reads as outside the card and cancels it.
          <ToggleGroup
            type="single"
            variant="segmented-pill"
            size="sm"
            className="max-w-full flex-wrap"
            aria-label={t(
              'auto.components.diff.comments.DiffCommentPopover.factoryTarget',
              'Send to'
            )}
            value={targetName}
            onValueChange={(value) => value && setTargetName(value)}
            disabled={submitting}
          >
            <ToggleGroupItem value={NOTE_TARGET}>
              {t('auto.components.diff.comments.DiffCommentPopover.factoryTargetNote', 'Note')}
            </ToggleGroupItem>
            {factory.agents.map((target) => (
              <ToggleGroupItem key={target.name} value={target.name}>
                {target.role === 'architect'
                  ? t(
                      'auto.components.diff.comments.DiffCommentPopover.factoryTargetArchitect',
                      'Architect'
                    )
                  : target.name}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        )}

        {/* Footer */}
        <div className="orca-diff-comment-popover-footer">
          <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={submitting}>
            {t('auto.components.diff.comments.DiffCommentPopover.2b3ce6d394', 'Cancel')}
          </Button>
          {sendTarget && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void handleSubmit(true)}
              disabled={!canSubmit}
            >
              {t('auto.components.diff.comments.DiffCommentPopover.addToReview', 'Add to Review')}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            aria-label={idleLabel}
            onClick={() => void handleSubmit()}
            disabled={!canSubmit}
          >
            {submitting ? busyLabel : idleLabel}
            {!submitting && <CornerDownLeft className="ml-1 size-3 opacity-70" />}
          </Button>
        </div>
      </div>
    </div>
  )
}
