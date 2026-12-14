import { useCallback, useEffect, useId, useRef } from 'react'
import type { ComponentProps } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { SparseCheckoutPresetDraftForm } from './SparseCheckoutPresetDraftForm'

export function SparsePresetInlineEditor({
  onDismiss,
  ...props
}: ComponentProps<typeof SparseCheckoutPresetDraftForm> & {
  onDismiss?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const titleId = useId()
  const editorRef = useRef<HTMLElement | null>(null)
  const dismissHandler = onDismiss ?? props.onCancel
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      editorRef.current?.scrollIntoView({ block: 'center', behavior: 'auto' })
    })
    return () => cancelAnimationFrame(frame)
  }, [])
  useEffect(() => {
    const node = editorRef.current
    if (!node) {
      return
    }
    const handleDismissEvent = (): void => {
      if (!props.submitting) {
        dismissHandler()
      }
    }
    node.addEventListener('orca:dismiss-sparse-editor', handleDismissEvent)
    return () => node.removeEventListener('orca:dismiss-sparse-editor', handleDismissEvent)
  }, [dismissHandler, props.submitting])
  const focusName = useCallback((node: HTMLInputElement | null) => {
    node?.focus()
    node?.closest('[data-sparse-preset-editor]')?.scrollIntoView({ block: 'start' })
  }, [])
  return (
    <section
      role="region"
      ref={editorRef}
      data-sparse-preset-editor="true"
      aria-labelledby={titleId}
      className="space-y-3 border-t border-border pt-3"
      onKeyDown={(event) => {
        // IME Escape cancels a candidate; keep it from dismissing the editor.
        if (event.key === 'Escape' && !isImeOwnedKeyboardEvent(event)) {
          event.preventDefault()
          event.stopPropagation()
          if (!props.submitting) {
            dismissHandler()
          }
        }
      }}
    >
      <h4 id={titleId} className="text-sm font-medium">
        {props.draft.mode === 'new'
          ? t('sparsePreset.new', 'New sparse preset')
          : t('sparsePreset.edit', 'Edit sparse preset')}
      </h4>
      <SparseCheckoutPresetDraftForm
        {...props}
        setNameInputNode={props.setNameInputNode ?? focusName}
      />
    </section>
  )
}
