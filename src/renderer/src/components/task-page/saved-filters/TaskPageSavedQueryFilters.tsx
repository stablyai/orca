import { useFieldError, useSubmitAttempt } from '@/components/ui/field-error'
import { isUtf8ByteLengthWithinLimit } from '../../../../../shared/text/utf8-byte-limits'
import { useState } from 'react'
import { Check, ListFilter, Pencil, Plus, Trash2 } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { composedCommandFilter } from '@/components/ui/command-composed-filter'
import {
  Command,
  CommandInput,
  CommandList,
  CommandItem,
  CommandEmpty
} from '@/components/ui/command'
import { Textarea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

export type SavedQueryFilter = {
  id: string
  name: string
  query: string
}

type SavedQueryFilterInput = Omit<SavedQueryFilter, 'id'>

type SavedFilterDraft = SavedQueryFilterInput & {
  mode: 'create' | 'edit'
  id: string | null
  /** The filter as it was when the edit opened, so the caller can reject a stale edit. */
  original: SavedQueryFilter | null
}

export type SavedQueryFilterLimits = {
  maxFilters: number
  maxNameLength: number
} & (
  | { maxQueryBytes: number; maxQueryChars?: never }
  /** GitHub stores queries by character count, not UTF-8 bytes. */
  | { maxQueryChars: number; maxQueryBytes?: never }
)

function isQueryWithinLimit(query: string, limits: SavedQueryFilterLimits): boolean {
  return limits.maxQueryChars !== undefined
    ? query.length <= limits.maxQueryChars
    : isUtf8ByteLengthWithinLimit(query, limits.maxQueryBytes)
}

/** Provider-specific dialog copy, already translated by the caller. */
export type SavedQueryFilterCopy = {
  createTitle: string
  editTitle: string
  description: string
  queryLabel: string
  queryTooLong: string
}

type TaskPageSavedQueryFiltersProps = {
  filters: readonly SavedQueryFilter[]
  activeFilterId: string | null
  currentQuery: string
  limits: SavedQueryFilterLimits
  copy: SavedQueryFilterCopy
  /** Keeps form field ids unique when more than one provider renders this menu. */
  fieldIdPrefix: string
  /** Edit the stored query, not the applied search text. GitHub scopes the applied text by tab. */
  editStoredQuery?: boolean
  disabled?: boolean
  loading?: boolean
  error?: string | null
  onRetry?: () => void
  onApply: (filter: SavedQueryFilter) => Promise<void>
  onCreate: (filter: SavedQueryFilterInput) => Promise<void>
  onUpdate: (id: string, filter: SavedQueryFilterInput, original: SavedQueryFilter) => Promise<void>
  onDelete: (id: string, original: SavedQueryFilter) => Promise<void>
}

function normalizedName(name: string): string {
  return name.trim().toLowerCase()
}

export function TaskPageSavedQueryFilters({
  filters,
  activeFilterId,
  currentQuery,
  limits,
  copy,
  fieldIdPrefix,
  editStoredQuery = false,
  onApply,
  onCreate,
  onUpdate,
  onDelete,
  disabled = false,
  loading = false,
  error,
  onRetry
}: TaskPageSavedQueryFiltersProps): React.JSX.Element {
  const t = useTranslate()
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [draft, setDraft] = useState<SavedFilterDraft | null>(null)
  const filterLimitReached = filters.length >= limits.maxFilters
  const duplicateName = draft
    ? filters.some(
        (filter) =>
          filter.id !== draft.id && normalizedName(filter.name) === normalizedName(draft.name)
      )
    : false
  const [attempted, setAttempted] = useSubmitAttempt(draft !== null)
  const nameError = useFieldError(attempted && !draft?.name.trim())
  const queryTooLong = draft && !isQueryWithinLimit(draft.query, limits)
  const queryError = useFieldError(
    attempted && (!draft?.query.trim() || (queryTooLong && copy.queryTooLong))
  )
  const canSubmit =
    draft?.name.trim() &&
    draft.name.length <= limits.maxNameLength &&
    draft.query.trim() &&
    !queryTooLong &&
    !duplicateName

  const openCreateDialog = (): void => {
    setPopoverOpen(false)
    setDraft({ mode: 'create', id: null, original: null, name: '', query: currentQuery.trim() })
  }

  const openEditDialog = (filter: SavedQueryFilter): void => {
    setPopoverOpen(false)
    setDraft({
      mode: 'edit',
      id: filter.id,
      original: { id: filter.id, name: filter.name, query: filter.query },
      name: filter.name,
      query: !editStoredQuery && filter.id === activeFilterId ? currentQuery.trim() : filter.query
    })
  }

  const saveDraft = async (): Promise<void> => {
    setAttempted(true)
    if (!draft || disabled || !canSubmit) {
      return
    }
    const value = { name: draft.name.trim(), query: draft.query.trim() }
    await (draft.mode === 'edit' && draft.id && draft.original
      ? onUpdate(draft.id, value, draft.original)
      : onCreate(value))
    setDraft(null)
  }

  const savedFiltersLabel = t(
    'auto.components.TaskPageJiraSavedFilters.6c381858a1',
    'Saved filters'
  )
  return (
    <>
      <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" size="toolbar" aria-label={savedFiltersLabel}>
            <ListFilter />
            <span className="@max-[40rem]/rail-page:hidden">{savedFiltersLabel}</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" sideOffset={6} className="w-72">
          <div className="border-b border-border/50 px-3 py-2">
            <p className="text-xs font-medium">
              {t('auto.components.TaskPageJiraSavedFilters.6c381858a1', 'Saved filters')}
            </p>
          </div>
          {error ? (
            <div className="space-y-2 p-3">
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
              {onRetry ? (
                <Button size="xs" variant="outline" onClick={onRetry}>
                  {t('jira.savedFilters.retry', 'Retry')}
                </Button>
              ) : null}
            </div>
          ) : null}
          <Command filter={composedCommandFilter}>
            <CommandInput placeholder={t('jira.savedFilters.find', 'Find a saved filter')} />
            <CommandList className="max-h-72">
              {filters.length > 0 ? (
                <CommandEmpty>
                  {t('jira.savedFilters.noMatch', 'No matching filters.')}
                </CommandEmpty>
              ) : null}
              {filters.length === 0 ? (
                <p className="px-2 py-4 text-center text-xs text-muted-foreground">
                  {t(
                    'auto.components.TaskPageJiraSavedFilters.d14121662d',
                    'No saved filters yet.'
                  )}
                </p>
              ) : (
                filters.map((filter) => {
                  const active = filter.id === activeFilterId
                  return (
                    <CommandItem
                      key={filter.id}
                      value={filter.name}
                      disabled={disabled}
                      className="group"
                      onSelect={() => {
                        setPopoverOpen(false)
                        void onApply(filter).catch(() => {})
                      }}
                    >
                      <div
                        aria-current={active ? 'true' : undefined}
                        data-current={active ? 'true' : undefined}
                        className="flex min-w-0 flex-1 items-center gap-2 text-xs"
                      >
                        <Check
                          aria-hidden
                          className={active ? 'size-3.5 shrink-0' : 'size-3.5 shrink-0 opacity-0'}
                        />
                        <span className="truncate">{filter.name}</span>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={t(
                          'auto.components.TaskPageJiraSavedFilters.af0dd8c528',
                          'Edit {{value0}}',
                          { value0: filter.name }
                        )}
                        onClick={(event) => {
                          event.stopPropagation()
                          openEditDialog(filter)
                        }}
                        onKeyDown={(event) => {
                          // Why: cmdk selects the highlighted row on a bubbling Enter, which would apply a filter.
                          if (event.key === 'Enter') {
                            event.stopPropagation()
                          }
                        }}
                        disabled={disabled}
                      >
                        <Pencil />
                      </Button>
                    </CommandItem>
                  )
                })
              )}
            </CommandList>
          </Command>
          <div className="border-t border-border/50 p-1">
            {filterLimitReached ? (
              <p className="px-2 py-1 text-[11px] text-muted-foreground">
                {t(
                  'auto.components.TaskPageJiraSavedFilters.bae9bd87bf',
                  'You can save up to {{value0}} filters.',
                  { value0: limits.maxFilters }
                )}
              </p>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-full justify-start"
              disabled={disabled || loading || filterLimitReached}
              onClick={openCreateDialog}
            >
              <Plus />
              {t('auto.components.TaskPageJiraSavedFilters.85506127a5', 'Save current filter')}
            </Button>
          </div>
        </PopoverContent>
      </Popover>

      <Dialog open={draft !== null} onOpenChange={(open) => !open && setDraft(null)}>
        <DialogContent showCloseButton={false} className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{draft?.mode === 'edit' ? copy.editTitle : copy.createTitle}</DialogTitle>
            <DialogDescription>{copy.description}</DialogDescription>
          </DialogHeader>

          <form
            noValidate
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault()
              void saveDraft().catch(() => {})
            }}
          >
            <div className="space-y-2">
              <Label htmlFor={`${fieldIdPrefix}-saved-filter-name`}>
                {t('auto.components.TaskPageJiraSavedFilters.e4c2f52972', 'Name')}
              </Label>
              <Input
                id={`${fieldIdPrefix}-saved-filter-name`}
                autoFocus
                required
                maxLength={limits.maxNameLength}
                disabled={disabled}
                value={draft?.name ?? ''}
                aria-invalid={duplicateName || undefined}
                {...nameError.props}
                onChange={(event) =>
                  setDraft((current) =>
                    current ? { ...current, name: event.target.value } : current
                  )
                }
              />
              {nameError.hint}
              {duplicateName ? (
                <p role="alert" className="text-xs text-destructive">
                  {t(
                    'auto.components.TaskPageJiraSavedFilters.0ab71bb840',
                    'A saved filter with this name already exists.'
                  )}
                </p>
              ) : null}
            </div>

            <div className="space-y-2">
              <Label htmlFor={`${fieldIdPrefix}-saved-filter-query`}>{copy.queryLabel}</Label>
              <Textarea
                id={`${fieldIdPrefix}-saved-filter-query`}
                {...queryError.props}
                required
                rows={5}
                maxLength={limits.maxQueryChars ?? limits.maxQueryBytes}
                disabled={disabled}
                value={draft?.query ?? ''}
                onChange={(event) =>
                  setDraft((current) =>
                    current ? { ...current, query: event.target.value } : current
                  )
                }
                variant="code"
              />
              {queryError.hint}
            </div>

            {error ? (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            ) : null}
            <DialogFooter className={draft?.mode === 'edit' ? 'sm:justify-between' : undefined}>
              {draft?.mode === 'edit' ? (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={disabled}
                  onClick={() => {
                    if (draft.id && draft.original) {
                      void onDelete(draft.id, draft.original)
                        .then(() => setDraft(null))
                        .catch(() => {})
                    }
                  }}
                >
                  <Trash2 />
                  {t('auto.components.TaskPageJiraSavedFilters.7b21c59a26', 'Delete filter')}
                </Button>
              ) : null}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={() => setDraft(null)}>
                  {t('auto.components.TaskPageJiraSavedFilters.a62f9db53d', 'Cancel')}
                </Button>
                <Button type="submit" size="sm" disabled={disabled}>
                  {draft?.mode === 'edit'
                    ? t('auto.components.TaskPageJiraSavedFilters.c77189bc0c', 'Update filter')
                    : t('auto.components.TaskPageJiraSavedFilters.19af906d12', 'Save filter')}
                </Button>
              </div>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
