import { useId } from 'react'
import { Check, LoaderCircle, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { useFieldError } from '@/components/ui/field-error'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import {
  normalizeGitLabLabels,
  parseGitLabLabelDraft,
  toggleGitLabLabelDraft
} from './gitlab-item-dialog-parts'
import type { GitLabDetailsEditing } from './use-gitlab-details-editing'
import type { GitLabItemDialogState } from './use-gitlab-item-dialog-state'

type Props = Pick<
  GitLabItemDialogState,
  | 'bodyDraft'
  | 'detailsSaving'
  | 'labelDraft'
  | 'labelOptions'
  | 'labelOptionsLoading'
  | 'setBodyDraft'
  | 'setLabelDraft'
  | 'setTitleDraft'
  | 'titleDraft'
> &
  Pick<GitLabDetailsEditing, 'handleCancelDetailsEdit' | 'handleSaveDetails'> & {
    itemLabels: readonly string[]
    titleField: ReturnType<typeof useFieldError>
    onSubmitAttempt: () => void
  }

export function GitLabDetailsForm({
  bodyDraft,
  detailsSaving,
  handleCancelDetailsEdit,
  handleSaveDetails,
  itemLabels,
  labelDraft,
  labelOptions,
  labelOptionsLoading,
  onSubmitAttempt,
  setBodyDraft,
  setLabelDraft,
  setTitleDraft,
  titleDraft,
  titleField
}: Props): React.JSX.Element {
  const t = useTranslate()
  const titleFieldId = useId()
  const bodyFieldId = useId()
  const labelsFieldId = useId()
  const labelSuggestionOptions = normalizeGitLabLabels([
    ...(labelOptions ?? []),
    ...normalizeGitLabLabels(itemLabels),
    ...parseGitLabLabelDraft(labelDraft)
  ])

  return (
    <form
      data-gitlab-details-editor
      className="space-y-3"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !isImeOwnedKeyboardEvent(event) && !detailsSaving) {
          event.preventDefault()
          handleCancelDetailsEdit()
        }
      }}
      onSubmit={(event) => {
        event.preventDefault()
        onSubmitAttempt()
        if (titleDraft.trim()) {
          void handleSaveDetails()
        }
      }}
    >
      <div>
        <label
          htmlFor={titleFieldId}
          className="mb-1 block text-xs font-medium text-muted-foreground"
        >
          {t('auto.components.GitLabItemDialog.89f3f19368', 'Title')}
        </label>
        <input
          {...titleField.props}
          id={titleFieldId}
          value={titleDraft}
          onChange={(event) => setTitleDraft(event.target.value)}
          disabled={detailsSaving}
          className="h-9 w-full rounded-md border border-input bg-transparent px-2.5 text-sm shadow-xs focus:border-ring focus:outline-none focus:ring-[3px] focus:ring-ring/50 aria-invalid:border-destructive aria-invalid:focus:ring-destructive/20"
        />
        {titleField.hint}
      </div>
      <div>
        <label
          htmlFor={bodyFieldId}
          className="mb-1 block text-xs font-medium text-muted-foreground"
        >
          {t('auto.components.GitLabItemDialog.908d8d2a73', 'Description')}
        </label>
        <textarea
          id={bodyFieldId}
          value={bodyDraft}
          onChange={(event) => setBodyDraft(event.target.value)}
          rows={8}
          disabled={detailsSaving}
          className="min-h-40 w-full resize-y rounded-md border border-input bg-transparent px-2.5 py-2 text-sm shadow-xs focus:border-ring focus:outline-none focus:ring-[3px] focus:ring-ring/50"
        />
      </div>
      <div>
        <label
          htmlFor={labelsFieldId}
          className="mb-1 block text-xs font-medium text-muted-foreground"
        >
          {t('auto.components.GitLabItemDialog.dde24ade55', 'Labels')}
        </label>
        <input
          id={labelsFieldId}
          value={labelDraft}
          onChange={(event) => setLabelDraft(event.target.value)}
          disabled={detailsSaving}
          placeholder={t('auto.components.GitLabItemDialog.3c0b6ccca7', 'bug, backend')}
          className="h-9 w-full rounded-md border border-input bg-transparent px-2.5 text-sm shadow-xs focus:border-ring focus:outline-none focus:ring-[3px] focus:ring-ring/50"
        />
        {labelOptionsLoading || labelSuggestionOptions.length > 0 ? (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {labelOptionsLoading ? (
              <span className="inline-flex h-6 items-center gap-1 rounded-full border border-border/50 px-2 text-[11px] text-muted-foreground">
                <LoaderCircle className="size-3 animate-spin" />
                {t('auto.components.GitLabItemDialog.717b706849', 'Loading labels')}
              </span>
            ) : null}
            {labelSuggestionOptions.map((label) => {
              const selected = parseGitLabLabelDraft(labelDraft).some(
                (item) => item.toLowerCase() === label.toLowerCase()
              )
              return (
                <button
                  key={label}
                  type="button"
                  disabled={detailsSaving}
                  onClick={() => setLabelDraft(toggleGitLabLabelDraft(labelDraft, label))}
                  className={cn(
                    'inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] transition-colors',
                    selected
                      ? 'border-primary/40 bg-primary/10 text-primary'
                      : 'border-border/50 bg-muted/30 text-muted-foreground hover:bg-muted/60'
                  )}
                >
                  {selected ? <Check className="size-3" /> : null}
                  {label}
                </button>
              )
            })}
          </div>
        ) : null}
      </div>
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={detailsSaving}
          onClick={handleCancelDetailsEdit}
        >
          <X className="size-3.5" />
          {t('auto.components.GitLabItemDialog.f72fad3b16', 'Cancel')}
        </Button>
        <Button type="submit" size="sm" disabled={detailsSaving}>
          {detailsSaving ? (
            <LoaderCircle className="size-3.5 animate-spin" />
          ) : (
            <Check className="size-3.5" />
          )}
          {t('auto.components.GitLabItemDialog.93f79a3fc1', 'Save')}
        </Button>
      </div>
    </form>
  )
}
