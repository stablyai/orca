import React from 'react'
import { Check, LoaderCircle, Pencil, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import type { ChecksPanelActiveContentModel } from '@/components/right-sidebar/checks-panel/presentation/active-content-props'
import { useTranslate } from '@/i18n/use-translate'

export function PullRequestTabTitle({
  model
}: {
  model: ChecksPanelActiveContentModel
}): React.JSX.Element | null {
  const t = useTranslate()
  if (!model.activeReview) {
    return null
  }
  if (model.editingTitle) {
    return (
      <div className="my-2 flex items-center gap-1.5">
        <ImeInput
          ref={model.titleInputRef}
          className="flex-1 rounded-md border border-border bg-background px-2.5 py-1.5 text-lg font-semibold text-foreground outline-none focus:ring-1 focus:ring-ring"
          value={model.titleDraft}
          onChange={(e) => model.setTitleDraft(e.target.value)}
          onKeyDown={model.handleTitleKeyDown}
          disabled={model.titleSaving}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="text-emerald-500 hover:text-emerald-400"
          aria-label={t('auto.components.right.sidebar.ChecksPanel.2ab7fd4b6d', 'Save')}
          onClick={() => void model.handleSaveTitle()}
          disabled={model.titleSaving}
        >
          {model.titleSaving ? (
            <LoaderCircle className="size-3.5 animate-spin" />
          ) : (
            <Check className="size-3.5" />
          )}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="text-muted-foreground hover:text-foreground"
          aria-label={t('auto.components.right.sidebar.ChecksPanel.058039787c', 'Cancel')}
          onClick={model.handleCancelEdit}
          disabled={model.titleSaving}
        >
          <X className="size-3.5" />
        </Button>
      </div>
    )
  }
  return (
    <div className="group/title my-2 flex items-start gap-2">
      <h1 className="min-w-0 flex-1 text-2xl font-semibold leading-[1.3] text-foreground">
        {model.activeReview.title}
      </h1>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={t('pullRequestTab.editTitle', 'Edit title')}
        onClick={model.handleStartEdit}
        className="mt-1 shrink-0 text-muted-foreground can-hover:opacity-0 group-hover/title:opacity-100 focus-visible:opacity-100"
      >
        <Pencil className="size-3.5" />
      </Button>
    </div>
  )
}
