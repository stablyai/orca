import React from 'react'
import { Check, LoaderCircle, Pencil, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import { useTranslate } from '@/i18n/use-translate'

export function PullRequestTabTitle({
  title,
  editingTitle,
  titleDraft,
  titleSaving,
  titleInputRef,
  onTitleDraftChange,
  onTitleKeyDown,
  onStartEdit,
  onSaveTitle,
  onCancelEdit
}: {
  title: string
  editingTitle: boolean
  titleDraft: string
  titleSaving: boolean
  titleInputRef: React.RefObject<HTMLInputElement | null>
  onTitleDraftChange: (value: string) => void
  onTitleKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void
  onStartEdit: () => void
  onSaveTitle: () => void
  onCancelEdit: () => void
}): React.JSX.Element {
  const t = useTranslate()
  if (editingTitle) {
    return (
      <div className="my-2 flex items-center gap-1.5">
        <ImeInput
          ref={titleInputRef}
          aria-label={t('pullRequestTab.titleInput', 'Pull request title')}
          className="flex-1 rounded-md border border-border bg-background px-2.5 py-1.5 text-lg font-semibold text-foreground outline-none focus:ring-1 focus:ring-ring"
          value={titleDraft}
          onChange={(e) => onTitleDraftChange(e.target.value)}
          onKeyDown={onTitleKeyDown}
          disabled={titleSaving}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t('auto.components.right.sidebar.ChecksPanel.2ab7fd4b6d', 'Save')}
          onClick={onSaveTitle}
          disabled={titleSaving}
        >
          {titleSaving ? (
            <LoaderCircle className="size-3.5 animate-spin text-status-success" />
          ) : (
            <Check className="size-3.5 text-status-success" />
          )}
        </Button>
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          aria-label={t('auto.components.right.sidebar.ChecksPanel.058039787c', 'Cancel')}
          onClick={onCancelEdit}
          disabled={titleSaving}
        >
          <X className="size-3.5" />
        </Button>
      </div>
    )
  }
  return (
    <div className="group/title my-2 flex items-start gap-2">
      <h1 className="min-w-0 flex-1 text-2xl font-semibold leading-[1.3] text-foreground">
        {title}
      </h1>
      <span className="mt-1 shrink-0 can-hover:opacity-0 group-hover/title:opacity-100 focus-within:opacity-100">
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          aria-label={t('pullRequestTab.editTitle', 'Edit title')}
          onClick={onStartEdit}
        >
          <Pencil className="size-3.5" />
        </Button>
      </span>
    </div>
  )
}
