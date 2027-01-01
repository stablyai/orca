import { useGitHubTextareaImages } from '@/components/github/use-github-textarea-images'
import {
  useGitHubImagePending,
  type GitHubImageIntake
} from '@/components/github/use-github-image-uploads'
import { ImeTextarea } from '@/lib/text-input/ime/ime-text-field'
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Bold, Code2, Italic, List, Quote } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { cn } from '@/lib/class-names'
import { isImeCompositionKeyDown } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { replaceTextareaText } from '@/lib/text-input/replace-textarea-text'
import {
  getCommentBodySubmitState,
  hasBoundedCommentBodyText
} from '@/lib/source-control/review/comments/comment-body-submit-state'
import {
  clearRightPanelCommentFocusTimer,
  scheduleRightPanelCommentFocusTimer
} from './right-panel-comment-focus-timers'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { useActiveEditorTransientDraft } from '../../../diff-comments/active-diff-comment-drafts'
import { codeHostErrorText } from '@/lib/source-control/remote/code-host-error-copy'
import { useUnsentReviewText } from '@/lib/source-control/review/comments/use-unsent-review-text'

export type RightPanelCommentSubmitResult = { ok: true } | { ok: false; error: string }

type MarkdownAction = 'bold' | 'italic' | 'code' | 'quote' | 'list'

type RightPanelCommentComposerProps = {
  draftKey: string
  imageUploadAddress?: GitHubImageIntake['address']
  placeholder: string
  submitLabel: string
  onSubmit: (body: string) => Promise<RightPanelCommentSubmitResult>
  disabled?: boolean
  disabledReason?: string
  autoFocus?: boolean
  className?: string
  onCancel?: () => void
}

function applyMarkdownAction(value: string, start: number, end: number, action: MarkdownAction) {
  const selected = value.slice(start, end)
  switch (action) {
    case 'bold':
      return {
        value: `${value.slice(0, start)}**${selected || 'strong text'}**${value.slice(end)}`,
        selectionStart: start + 2,
        selectionEnd: start + 2 + (selected || 'strong text').length
      }
    case 'italic':
      return {
        value: `${value.slice(0, start)}_${selected || 'emphasis'}_${value.slice(end)}`,
        selectionStart: start + 1,
        selectionEnd: start + 1 + (selected || 'emphasis').length
      }
    case 'code': {
      const code = selected || 'code'
      // Why: a backtick inside one line would close a single-backtick span early; multiline keeps
      // one backtick so a longer run at a line start can't become a fence that swallows later text.
      let run = 0
      if (!code.includes('\n')) {
        for (const [ticks] of code.matchAll(/`+/g)) {
          run = Math.max(run, ticks.length)
        }
      }
      const fence = '`'.repeat(run + 1)
      const pad = run > 0 && (code.startsWith('`') || code.endsWith('`')) ? ' ' : ''
      const open = fence + pad
      return {
        value: `${value.slice(0, start)}${open}${code}${pad}${fence}${value.slice(end)}`,
        selectionStart: start + open.length,
        selectionEnd: start + open.length + code.length
      }
    }
    case 'quote':
    case 'list': {
      const isQuote = action === 'quote'
      const marker = isQuote ? '> ' : '- '
      const leadingNewline = start === 0 || value[start - 1] === '\n' ? '' : '\n'
      const lines = (selected || (isQuote ? 'quote' : 'item')).split('\n')
      const formatted = lines
        .map((line, index) => {
          if (isQuote ? line === '' && index === lines.length - 1 : line.trim() === '') {
            return line
          }
          return `${marker}${line}`
        })
        .join('\n')
      const insertionStart = start + leadingNewline.length
      const firstMarker = formatted.indexOf(marker)
      return {
        value: `${value.slice(0, start)}${leadingNewline}${formatted}${value.slice(end)}`,
        selectionStart: insertionStart + (firstMarker === -1 ? 0 : firstMarker + marker.length),
        selectionEnd: insertionStart + formatted.length
      }
    }
  }
}

export function RightPanelCommentComposer({
  draftKey,
  imageUploadAddress,
  placeholder,
  submitLabel,
  onSubmit,
  disabled,
  disabledReason,
  autoFocus,
  className,
  onCancel
}: RightPanelCommentComposerProps): React.JSX.Element {
  const t = useTranslate()
  const {
    body,
    setBody,
    setUploading,
    discardBlank,
    sending: submitting,
    send,
    discard
  } = useUnsentReviewText(draftKey)
  const imagePending = useGitHubImagePending()
  const [error, setError] = useState<string | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  useActiveEditorTransientDraft(body.trim().length > 0 || imagePending.pending, textareaRef)
  const images = useGitHubTextareaImages(textareaRef, body, setBody, {
    address: imageUploadAddress,
    onPending: imagePending.onPending,
    enabled: !!imageUploadAddress && !disabled && !submitting
  })
  // The box shows an upload's label that the body leaves out, until it ends or is erased.
  const uploading = images.value !== body
  // Layout cleanup clears the flag before the draft store drops a blank draft left on unmount.
  useLayoutEffect(() => {
    if (!uploading) {
      return
    }
    const textarea = textareaRef.current
    setUploading(true)
    return () => {
      setUploading(false)
      // A failed upload must not leave an empty box behind, nor close one being typed in.
      if (document.activeElement !== textarea) {
        discardBlank()
      }
    }
  }, [discardBlank, setUploading, uploading])
  const autoFocusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const selectionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const isMac = navigator.userAgent.includes('Mac')

  useEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) {
      return
    }
    textarea.style.height = '0px'
    textarea.style.height = `${Math.min(textarea.scrollHeight, 180)}px`
  }, [body])

  useEffect(() => {
    if (!autoFocus) {
      clearRightPanelCommentFocusTimer(autoFocusTimerRef)
      return
    }
    scheduleRightPanelCommentFocusTimer(autoFocusTimerRef, () => textareaRef.current?.focus())
    return () => clearRightPanelCommentFocusTimer(autoFocusTimerRef)
  }, [autoFocus])

  const { attachDrop, change: changeImageBody, value: imageDisplayValue } = images
  const { pendingRef: imagePendingRef } = imagePending
  const hasImageUpload = !!imageUploadAddress
  const setTextareaRef = useCallback(
    (node: HTMLTextAreaElement | null) => {
      if (hasImageUpload) {
        attachDrop(node)
      } else {
        textareaRef.current = node
      }
      if (node === null) {
        // Cancel selection restoration on unmount so toolbar callbacks cannot focus a stale textarea.
        clearRightPanelCommentFocusTimer(selectionTimerRef)
      }
    },
    [attachDrop, hasImageUpload]
  )

  const stopPropagation = useCallback((event: React.SyntheticEvent) => {
    event.stopPropagation()
  }, [])

  const applyAction = useCallback(
    (action: MarkdownAction) => {
      const textarea = textareaRef.current
      if (!textarea) {
        return
      }
      const { value } = textarea
      let { selectionStart, selectionEnd } = textarea
      if ((action === 'bold' || action === 'italic') && selectionStart !== selectionEnd) {
        // Markdown emphasis markers must touch the selected words, not the surrounding spaces.
        const selected = value.slice(selectionStart, selectionEnd)
        const words = selected.trim()
        if (!words) {
          textarea.focus()
          return
        }
        selectionStart += selected.length - selected.trimStart().length
        selectionEnd = selectionStart + words.length
      }
      const next = applyMarkdownAction(value, selectionStart, selectionEnd, action)
      if (!replaceTextareaText(textarea, next.value, selectionStart, selectionEnd)) {
        changeImageBody(next.value)
      }
      scheduleRightPanelCommentFocusTimer(selectionTimerRef, () => {
        if (!textarea.isConnected) {
          return
        }
        textarea.focus()
        textarea.setSelectionRange(next.selectionStart, next.selectionEnd)
      })
    },
    [changeImageBody]
  )

  const submit = useCallback(async () => {
    const bodyState = getCommentBodySubmitState(body)
    if (bodyState.status === 'empty' || submitting || disabled || imagePendingRef.current) {
      return
    }
    if (bodyState.status === 'too-large-leading-whitespace') {
      setError(
        translate(
          'auto.components.right.sidebar.right.panel.comment.composer.commentTooLarge',
          'Comment is too large to submit safely.'
        )
      )
      return
    }
    setError(null)
    try {
      const sent = await send(async () => {
        // Raw draft: conversation replies keep leading indentation that opens a Markdown block.
        const result = await onSubmit(body)
        if (!result.ok) {
          setError(codeHostErrorText(result))
        }
        return result.ok
      })
      if (sent) {
        onCancel?.()
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : translate(
              'auto.components.right.sidebar.ChecksPanel.postCommentFailed',
              'Failed to post comment.'
            )
      )
    }
  }, [body, disabled, onCancel, onSubmit, send, submitting, imagePendingRef])
  const canSubmitComment = hasBoundedCommentBodyText(body)
  const submitDisabled = disabled || submitting || imagePending.pending || !canSubmitComment
  const submitDisabledReason = disabled && disabledReason ? disabledReason : undefined

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
      // IME confirm Enter may retain the modifier; submitting then would omit the final CJK syllable.
      if (isImeCompositionKeyDown(event)) {
        return
      }
      const modifierPressed = isMac ? event.metaKey : event.ctrlKey
      if (event.key === 'Enter' && modifierPressed) {
        event.preventDefault()
        void submit()
      }
    },
    [isMac, submit]
  )

  const toolbar = [
    {
      action: 'bold' as const,
      label: t('auto.components.right.sidebar.right.panel.comment.composer.256300f8ea', 'Bold'),
      icon: Bold
    },
    {
      action: 'italic' as const,
      label: t('auto.components.right.sidebar.right.panel.comment.composer.542bf6a7e2', 'Italic'),
      icon: Italic
    },
    {
      action: 'code' as const,
      label: t('auto.components.right.sidebar.right.panel.comment.composer.f49e0a21e0', 'Code'),
      icon: Code2
    },
    {
      action: 'quote' as const,
      label: t('auto.components.right.sidebar.right.panel.comment.composer.d6d9c3c947', 'Quote'),
      icon: Quote
    },
    {
      action: 'list' as const,
      label: t('auto.components.right.sidebar.right.panel.comment.composer.cf5a7aba6f', 'List'),
      icon: List
    }
  ]

  return (
    <div
      className={cn(
        'min-w-0 overflow-hidden rounded-md border border-border bg-background',
        className
      )}
      onClick={stopPropagation}
      onMouseDown={stopPropagation}
    >
      <ImeTextarea
        ref={setTextareaRef}
        value={imageDisplayValue}
        onPaste={images.onPaste}
        onBeforeInput={images.onBeforeInput}
        rows={3}
        className="block max-h-44 min-h-20 w-full min-w-0 resize-none bg-transparent px-2.5 py-2 text-[12px] leading-relaxed text-foreground outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-60"
        placeholder={placeholder}
        disabled={disabled || submitting}
        aria-invalid={Boolean(error)}
        title={disabled ? disabledReason : undefined}
        onChange={(event) => changeImageBody(event.target.value)}
        onKeyDown={handleKeyDown}
        onClick={stopPropagation}
      />
      <div className="flex min-w-0 items-center gap-0.5 border-t border-border px-2 py-1">
        {toolbar.map(({ action, label, icon: Icon }) => (
          <Tooltip key={action}>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={label}
                disabled={disabled || submitting}
                onClick={() => applyAction(action)}
              >
                <Icon className="size-3" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {label}
            </TooltipContent>
          </Tooltip>
        ))}
      </div>
      {error && (
        <div className="border-t border-border px-2.5 py-1.5 text-[11px] text-destructive wrap-anywhere">
          {error}
        </div>
      )}
      <div className="flex min-w-0 items-center justify-end gap-1 border-t border-border px-2 py-1.5">
        {onCancel && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={submitting}
            onClick={() => {
              discard()
              onCancel()
            }}
          >
            {t('auto.components.right.sidebar.right.panel.comment.composer.9bca633dee', 'Cancel')}
          </Button>
        )}
        <Tooltip>
          <TooltipTrigger asChild>
            {/* Disabled buttons drop pointer events and focus, so the wrapper carries the tooltip. */}
            <span
              className={cn(
                'inline-flex rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
                submitDisabled && 'cursor-not-allowed'
              )}
              tabIndex={submitDisabledReason ? 0 : undefined}
              aria-disabled={submitDisabled || undefined}
            >
              <Button
                type="button"
                size="xs"
                aria-label={submitLabel}
                aria-description={submitDisabledReason}
                aria-keyshortcuts={isMac ? 'Meta+Enter' : 'Control+Enter'}
                disabled={submitDisabled}
                onClick={() => void submit()}
              >
                {submitting
                  ? t(
                      'auto.components.right.sidebar.right.panel.comment.composer.87aff03d63',
                      'Sending...'
                    )
                  : submitLabel}
              </Button>
            </span>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {submitDisabledReason ? (
              <span>{submitDisabledReason}</span>
            ) : (
              <span className="flex items-center gap-2">
                <span>{submitLabel}</span>
                <ShortcutKeyCombo keys={[isMac ? '⌘' : 'Ctrl', 'Enter']} size="compact" />
              </span>
            )}
          </TooltipContent>
        </Tooltip>
      </div>
    </div>
  )
}
