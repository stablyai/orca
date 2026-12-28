import { useEffect, useRef } from 'react'
import type React from 'react'
import { Check, LoaderCircle, Pencil, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import type { ChecksPanelGroups } from '../panel/panel-groups'

/** The panel owns the draft, so a refresh or rerender never drops what was typed. */
export type PullRequestTitleEdit = Pick<
  ChecksPanelGroups['title'],
  'editingTitle' | 'titleDraft' | 'titleSaving' | 'setTitleDraft'
> &
  Pick<
    ChecksPanelGroups['titleActions'],
    'handleStartEdit' | 'handleCancelEdit' | 'handleSaveTitle' | 'handleTitleKeyDown'
  >

export function PullRequestHeaderTitle({
  title,
  openLabel,
  onOpen,
  edit,
  inputRef
}: {
  title: string
  openLabel: string
  onOpen: (event: React.MouseEvent<HTMLButtonElement>) => void
  /** Null where the provider or the person can't change the title. */
  edit: PullRequestTitleEdit | null
  inputRef: React.RefObject<HTMLInputElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  const editButtonRef = useRef<HTMLButtonElement>(null)
  const restoreEditFocusRef = useRef(false)
  const editingTitle = edit?.editingTitle ?? false
  useEffect(() => {
    if (!editingTitle && restoreEditFocusRef.current) {
      restoreEditFocusRef.current = false
      editButtonRef.current?.focus()
    }
  }, [editingTitle])
  const editLabel = t('pullRequestSidebar.editTitle', 'Edit title')
  if (edit?.editingTitle) {
    const saveLabel = t('auto.components.right.sidebar.ChecksPanel.2ab7fd4b6d', 'Save')
    const cancelLabel = t('auto.components.right.sidebar.ChecksPanel.058039787c', 'Cancel')
    return (
      <div className="flex items-center gap-1">
        <ImeInput
          ref={inputRef}
          aria-label={editLabel}
          className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-sm font-semibold text-foreground outline-none focus:ring-1 focus:ring-ring"
          value={edit.titleDraft}
          onChange={(event) => edit.setTitleDraft(event.target.value)}
          onKeyDown={(event) => {
            restoreEditFocusRef.current = event.key === 'Escape'
            edit.handleTitleKeyDown(event)
          }}
          disabled={edit.titleSaving}
        />
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={saveLabel}
          title={saveLabel}
          onClick={() => {
            restoreEditFocusRef.current = false
            void edit.handleSaveTitle()
          }}
          disabled={edit.titleSaving}
        >
          {edit.titleSaving ? (
            <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" />
          ) : (
            <Check className="size-4 text-status-success" />
          )}
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={cancelLabel}
          title={cancelLabel}
          onClick={() => {
            restoreEditFocusRef.current = false
            edit.handleCancelEdit()
          }}
          disabled={edit.titleSaving}
        >
          <X className="size-4" />
        </Button>
      </div>
    )
  }
  return (
    <div className="group/title flex items-start">
      <div className="min-w-0 flex-1">
        <button
          type="button"
          className="block max-w-full cursor-pointer rounded text-left text-lg leading-6 font-semibold tracking-[-0.015em] text-pretty wrap-anywhere text-foreground decoration-1 underline-offset-3 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50"
          title={openLabel}
          onClick={onOpen}
        >
          {title}
        </button>
      </div>
      {edit && (
        // Its space is always kept, so showing the pencil never rewraps the title.
        <span className="-mt-[3px] -mr-1.5 flex shrink-0 can-hover:not-group-hover/title:not-focus-within:opacity-0">
          <Button
            ref={editButtonRef}
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            aria-label={editLabel}
            title={editLabel}
            onClick={edit.handleStartEdit}
          >
            <Pencil className="size-3.5" />
          </Button>
        </span>
      )}
    </div>
  )
}
