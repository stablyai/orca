import { useId } from 'react'
import { Check, Pencil, Trash2, X } from 'lucide-react'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../ui/tooltip'
import { IgnoredEnvVarNote } from './IgnoredEnvVarNote'
import { ProjectKeyValueRow } from './ProjectKeyValueRow'
import { ProjectValueField } from './ProjectValueField'
import { reservedProjectEnvNamesText } from './reserved-project-env-names-text'

type ProjectEnvVarRowProps = {
  projectId: string
  envKey: string
  value: string
  isSaving: boolean
  anySaving: boolean
  editingValue: string | undefined
  onEditingValueChange: (next: string) => void
  onStartEdit: (key: string, value: string) => void
  onCancelEdit: () => void
  onSaveEdit: (key: string, value: string) => Promise<void>
  onRemove: (key: string) => Promise<void>
}

export function ProjectEnvVarRow({
  projectId,
  envKey,
  value,
  isSaving,
  anySaving,
  editingValue,
  onEditingValueChange,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onRemove
}: ProjectEnvVarRowProps): React.JSX.Element {
  const t = useTranslate()
  const noteId = useId()
  const reservedNoteId = useId()
  const isEditing = editingValue !== undefined
  const reservedText = reservedProjectEnvNamesText([envKey], t)
  const describedBy = reservedText ? `${reservedNoteId} ${noteId}` : noteId
  const startEdit = (): void => onStartEdit(envKey, value)
  const saveEdit = async (): Promise<void> => {
    if (isEditing) {
      await onSaveEdit(envKey, editingValue)
    }
  }
  useSaveBeforeWindowClose(editingValue, saveEdit)

  return (
    <ProjectKeyValueRow
      label={
        <span className="block truncate font-mono text-sm text-foreground" title={envKey}>
          {envKey}
        </span>
      }
      value={
        <>
          {isEditing ? (
            <ProjectValueField
              value={editingValue}
              disabled={isSaving}
              autoFocus
              placeholder={t('settings.project.env.valuePlaceholder', 'Value')}
              density="compact"
              aria-describedby={describedBy}
              onValueChange={onEditingValueChange}
              onSubmit={() => void saveEdit()}
              onCancel={onCancelEdit}
              onBlur={() => {
                if (!isSaving) {
                  void saveEdit()
                }
              }}
            />
          ) : (
            // Above a note as tall as the field, so a click on the next row lands after this one closes.
            <button
              type="button"
              disabled={anySaving}
              onClick={startEdit}
              title={value || undefined}
              aria-describedby={describedBy}
              className={`block w-full truncate text-left text-xs text-muted-foreground hover:text-foreground disabled:pointer-events-none disabled:opacity-60 has-[+p]:min-h-7 ${
                value ? 'font-mono' : ''
              }`}
            >
              {value || t('settings.project.env.emptyPlain', 'Empty')}
            </button>
          )}
          <IgnoredEnvVarNote id={noteId} projectId={projectId} name={envKey} value={value} />
        </>
      }
      actions={
        isEditing ? (
          <>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              disabled={isSaving}
              aria-label={t('common.save', 'Save')}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => void saveEdit()}
            >
              <Check className="size-3.5" />
            </Button>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              disabled={isSaving}
              aria-label={t('common.cancel', 'Cancel')}
              onMouseDown={(e) => e.preventDefault()}
              onClick={onCancelEdit}
            >
              <X className="size-3.5" />
            </Button>
          </>
        ) : (
          <>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted"
                  disabled={anySaving}
                  aria-label={t('settings.project.env.editValue', 'Edit value')}
                  onClick={startEdit}
                >
                  <Pencil className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {t('settings.project.env.editValue', 'Edit value')}
              </TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost-muted-destructive"
                  disabled={anySaving}
                  aria-label={t('settings.project.env.remove', 'Remove environment variable')}
                  onClick={() => void onRemove(envKey)}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {t('settings.project.env.removeShort', 'Remove variable')}
              </TooltipContent>
            </Tooltip>
          </>
        )
      }
      below={
        reservedText && (
          <p id={reservedNoteId} className="text-xs text-destructive">
            {reservedText}
          </p>
        )
      }
    />
  )
}
