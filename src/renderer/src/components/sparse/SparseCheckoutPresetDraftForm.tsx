import { useId, useState } from 'react'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { ChevronRight, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SparseDirectoryPicker } from './SparseDirectoryPicker'
import { SparseSelectedDirectoryList } from './SparseSelectedDirectoryList'
import { addSparseDirectoryEntries } from './sparse-directory-entry-input'
import { useTranslate } from '@/i18n/use-translate'
import { normalizeSparseDirectoryLines } from '../../../../shared/worktree/creation/sparse-directory-paths'
import type { SparsePresetDirectoryParseResult } from '@/components/sparse/sparse-preset-draft'

export type SparsePresetDraft = {
  /** A new preset stays selected on save even after its first save assigns an ID. */
  editSession?: symbol
  mode: 'new' | 'edit'
  presetId?: string
  name: string
  directoriesText: string
}

type SparseCheckoutPresetDraftFormProps = {
  draft: SparsePresetDraft
  parsedDirectories: SparsePresetDirectoryParseResult | null
  nameError: string | null
  submitting: boolean
  canSave: boolean
  setNameInputNode?: (node: HTMLInputElement | null) => void
  onDraftChange: (draft: SparsePresetDraft) => void
  onCancel: () => void
  onSave: () => void
  operationError?: string | null
  repoRootPath?: string
  repoHostId: ExecutionHostId
  repoConnectionId?: string
}

export function SparseCheckoutPresetDraftForm({
  draft,
  parsedDirectories,
  nameError,
  submitting,
  canSave,
  setNameInputNode,
  onDraftChange,
  onCancel,
  onSave,
  operationError,
  repoRootPath,
  repoHostId,
  repoConnectionId
}: SparseCheckoutPresetDraftFormProps): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const [nameTouched, setNameTouched] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const visibleNameError = attempted || nameTouched || draft.name.length > 0 ? nameError : null
  const directoryError =
    attempted || draft.directoriesText.length > 0 ? parsedDirectories?.error : null
  // Why: chips must survive a preset whose saved paths no longer parse.
  const selectedDirectories = normalizeSparseDirectoryLines(draft.directoriesText)
  const setDirectories = (next: string[]): void => {
    onDraftChange({ ...draft, directoriesText: next.join('\n') })
  }
  const addDirectories = (directories: string[]): void => {
    setDirectories(addSparseDirectoryEntries(selectedDirectories, directories))
  }
  const removeDirectory = (directory: string): void => {
    setDirectories(selectedDirectories.filter((entry) => entry !== directory))
  }
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault()
        event.stopPropagation()
        setAttempted(true)
        if (canSave && !nameError && parsedDirectories && !parsedDirectories.error) {
          onSave()
        }
      }}
    >
      <div className="space-y-3">
        <div className="space-y-2">
          <Label htmlFor={`${id}-name`}>{t('sparsePreset.name', 'Name')}</Label>
          <Input
            id={`${id}-name`}
            ref={setNameInputNode}
            value={draft.name}
            onChange={(event) => onDraftChange({ ...draft, name: event.target.value })}
            placeholder={t('sparsePreset.namePlaceholder', 'Web app and shared UI')}
            disabled={submitting}
            autoComplete="off"
            spellCheck={false}
            onBlur={() => setNameTouched(true)}
            aria-invalid={!!visibleNameError}
            aria-describedby={visibleNameError ? `${id}-name-error` : undefined}
          />
          {visibleNameError ? (
            <p id={`${id}-name-error`} className="text-xs text-destructive">
              {visibleNameError}
            </p>
          ) : null}
        </div>
        <div className="space-y-2">
          <Label id={`${id}-directories`}>{t('sparsePreset.directories', 'Directories')}</Label>
          <p id={`${id}-help`} className="text-xs text-muted-foreground">
            {t(
              'sparsePreset.pathInstructions',
              'Pick folders from the repository, or type any repo-relative path.'
            )}
          </p>
          <SparseDirectoryPicker
            key={JSON.stringify([repoHostId, repoConnectionId, repoRootPath])}
            rootPath={repoRootPath ?? ''}
            hostId={repoHostId}
            connectionId={repoConnectionId}
            invalid={!!directoryError}
            selected={selectedDirectories}
            disabled={submitting}
            describedById={`${id}-help ${id}-directory-status`}
            onAdd={addDirectories}
          />
          <SparseSelectedDirectoryList
            directories={selectedDirectories}
            disabled={submitting}
            onRemove={removeDirectory}
          />
          <p id={`${id}-directory-status`} aria-live="polite">
            {directoryError ? (
              <span className="text-xs text-destructive">{directoryError}</span>
            ) : null}
          </p>
        </div>
        <details className="group space-y-2 text-xs text-muted-foreground">
          <summary className="flex w-full cursor-pointer list-none items-center gap-1 [&::-webkit-details-marker]:hidden">
            {t('sparsePreset.details', 'What gets checked out?')}
            <ChevronRight
              aria-hidden="true"
              className="size-3.5 shrink-0 transition-transform group-open:rotate-90"
            />
          </summary>
          <p>
            {t(
              'sparsePreset.coneHelp',
              'Git also keeps files at the repository root and along the parent folders of these directories.'
            )}
          </p>
        </details>
      </div>
      <div className="space-y-3 border-t border-border pt-3">
        {operationError ? (
          <p role="alert" className="text-sm text-destructive">
            {operationError}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onCancel} disabled={submitting}>
            {t('sparsePreset.cancel', 'Cancel')}
          </Button>
          <Button
            type="submit"
            disabled={!canSave}
            aria-busy={submitting}
            aria-label={t('sparsePreset.save', 'Save preset')}
          >
            <span className="relative">
              <span className="data-[saving=true]:invisible" data-saving={submitting}>
                {t('sparsePreset.save', 'Save preset')}
              </span>
              {submitting ? (
                <span className="absolute inset-0 flex items-center justify-center">
                  <Loader2 className="size-4 animate-spin" />
                </span>
              ) : null}
            </span>
          </Button>
        </div>
      </div>
    </form>
  )
}
