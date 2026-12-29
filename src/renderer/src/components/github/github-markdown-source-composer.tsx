import React, { useEffect, useRef } from 'react'
import { cn } from '@/lib/class-names'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { GitHubImageTextarea } from './GitHubImageTextarea'
import type { GitHubImageUploadAddress } from './github-image-upload'

export type GitHubMarkdownSourceComposerProps = {
  imageUploadAddress?: GitHubImageUploadAddress | (() => GitHubImageUploadAddress)
  onImageUploadPendingChange?: (pending: boolean) => void
  errorId?: string
  value: string
  onChange: (value: string) => void
  placeholder: string
  minHeightClassName?: string
  className?: string
  disabled?: boolean
  autoFocus?: boolean
  onSubmitShortcut?: () => void
}

export function editorErrorAttributes(errorId?: string): Record<string, string> {
  return errorId ? { 'aria-invalid': 'true', 'aria-describedby': errorId } : {}
}

export const GITHUB_MARKDOWN_COMPOSER_FRAME_CLASS_NAME =
  'github-markdown-composer relative overflow-hidden rounded-md border border-input bg-background shadow-xs'

/** The composer as a plain Markdown textarea, for text the rich editor would rewrite. */
export function GitHubMarkdownSourceComposer({
  imageUploadAddress,
  onImageUploadPendingChange,
  errorId,
  value,
  onChange,
  placeholder,
  minHeightClassName = 'min-h-32',
  className,
  disabled = false,
  autoFocus = false,
  onSubmitShortcut
}: GitHubMarkdownSourceComposerProps): React.JSX.Element {
  const uploadPending = useRef(false)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  // The attribute focuses only a new box, not one that is open when its owner asks for the keyboard.
  useEffect(() => {
    if (autoFocus) {
      textareaRef.current?.focus()
    }
  }, [autoFocus])
  return (
    <div
      className={cn(GITHUB_MARKDOWN_COMPOSER_FRAME_CLASS_NAME, disabled && 'opacity-60', className)}
    >
      <GitHubImageTextarea
        aria-invalid={errorId ? true : undefined}
        aria-describedby={errorId}
        className={cn(
          'block max-h-[360px] w-full resize-y bg-transparent px-3 py-2 font-mono text-sm outline-none scrollbar-sleek',
          minHeightClassName
        )}
        imageUpload={{
          address: imageUploadAddress,
          onPending: (pending) => {
            uploadPending.current = pending
            onImageUploadPendingChange?.(pending)
          }
        }}
        ref={textareaRef}
        value={value}
        onValueChange={onChange}
        placeholder={placeholder}
        disabled={disabled}
        autoFocus={autoFocus}
        onKeyDown={(event) => {
          if (onSubmitShortcut && isScreenSubmitShortcut(event)) {
            event.preventDefault()
            // Why: the dialog around the composer submits on the same shortcut.
            event.stopPropagation()
            if (!uploadPending.current) {
              onSubmitShortcut()
            }
          }
        }}
      />
    </div>
  )
}
