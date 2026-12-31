import type React from 'react'
import { useEffect, useRef } from 'react'
import { Check, LoaderCircle, Pencil, X } from 'lucide-react'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import { useTranslate } from '@/i18n/use-translate'

/** The review's title: edited in place where the provider allows it, plain text elsewhere. */
export function ChecksPanelReviewTitle({
  title,
  editable,
  editing,
  draft,
  saving,
  inputRef,
  onStartEdit,
  onDraftChange,
  onKeyDown,
  onSave,
  onCancel
}: {
  title: string
  editable: boolean
  editing: boolean
  draft: string
  saving: boolean
  inputRef: React.RefObject<HTMLInputElement | null>
  onStartEdit: () => void
  onDraftChange: (draft: string) => void
  onKeyDown: (event: React.KeyboardEvent) => void
  onSave: () => void
  onCancel: () => void
}): React.JSX.Element {
  const titleRef = useRef<HTMLButtonElement>(null)
  const wasEditingRef = useRef(false)

  // Closing the editor removes the focused field, so Tab would start over from the top.
  useEffect(() => {
    if (wasEditingRef.current && !editing && document.activeElement === document.body) {
      titleRef.current?.focus()
    }
    wasEditingRef.current = editing
  }, [editing])

  const t = useTranslate()
  const saveLabel = t('auto.components.right.sidebar.ChecksPanel.2ab7fd4b6d', 'Save')
  const cancelLabel = t('auto.components.right.sidebar.ChecksPanel.058039787c', 'Cancel')
  return editable ? (
    editing ? (
      <div className="flex min-w-0 items-center gap-1">
        <ImeInput
          ref={inputRef}
          aria-label={t('auto.components.right.sidebar.SourceControl.7d6a8f0082', 'Title')}
          className="min-w-0 flex-1 text-[12px] bg-background border border-border rounded px-2 py-1 text-foreground outline-none focus:ring-1 focus:ring-ring"
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
          onKeyDown={onKeyDown}
          disabled={saving}
        />
        <button
          type="button"
          className="shrink-0 cursor-pointer rounded p-1 text-status-success transition-colors hover:bg-accent disabled:cursor-default disabled:opacity-50"
          title={saveLabel}
          aria-label={saveLabel}
          onClick={onSave}
          disabled={saving}
        >
          {saving ? (
            <LoaderCircle className="size-3.5 animate-spin" />
          ) : (
            <Check className="size-3.5" />
          )}
        </button>
        <button
          type="button"
          className="shrink-0 cursor-pointer rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-default disabled:opacity-50"
          title={cancelLabel}
          aria-label={cancelLabel}
          onClick={onCancel}
          disabled={saving}
        >
          <X className="size-3.5" />
        </button>
      </div>
    ) : (
      <button
        ref={titleRef}
        type="button"
        className="group/title flex w-[calc(100%+0.5rem)] items-start gap-1.5 cursor-pointer -mx-1 px-1 py-0.5 rounded text-left hover:bg-accent/40 transition-colors outline-none focus-visible:ring-1 focus-visible:ring-ring"
        onClick={onStartEdit}
      >
        <span className="select-text text-[12px] text-foreground leading-snug flex-1 wrap-anywhere">
          {title}
        </span>
        <Pencil className="size-3 text-muted-foreground/40 can-hover:opacity-0 group-hover/title:opacity-100 group-focus-visible/title:opacity-100 transition-opacity shrink-0 mt-0.5" />
      </button>
    )
  ) : (
    <div className="text-[12px] text-foreground leading-snug wrap-anywhere">{title}</div>
  )
}
