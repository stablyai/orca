import { Check, Pencil, Trash2, X } from 'lucide-react'
import { useSaveBeforeWindowClose } from '@/app-shell/shutdown/use-save-before-window-close'
import { useTranslate } from '@/i18n/use-translate'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Textarea } from '../../../ui/textarea'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../ui/tooltip'
import { ProjectKeyValueRow } from './ProjectKeyValueRow'
import { reservedProjectEnvNamesText } from './reserved-project-env-names-text'

type ProjectEnvVarRowProps = {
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
  const isEditing = editingValue !== undefined
  const reservedText = reservedProjectEnvNamesText([envKey], t)
  const startEdit = (): void => onStartEdit(envKey, value)
  const saveEdit = async (): Promise<void> => {
    if (isEditing) {
      await onSaveEdit(envKey, editingValue)
    }
  }
  useSaveBeforeWindowClose(editingValue, saveEdit)
  const isMultilineEdit = isEditing && /[\r\n]/.test(value)
  const editorProps = {
    value: editingValue,
    disabled: isSaving,
    autoFocus: true,
    placeholder: t('settings.project.env.valuePlaceholder', 'Value'),
    onChange: (e: { target: { value: string } }) => onEditingValueChange(e.target.value),
    onBlur: () => {
      if (!isSaving) {
        void saveEdit()
      }
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      if (isMultilineEdit ? isScreenSubmitShortcut(e) : e.key === 'Enter') {
        e.preventDefault()
        if (!isSaving) {
          void saveEdit()
        }
      } else if (e.key === 'Escape') {
        e.preventDefault()
        onCancelEdit()
      }
    }
  }

  return (
    <ProjectKeyValueRow
      label={
        <span className="block truncate font-mono text-sm text-foreground" title={envKey}>
          {envKey}
        </span>
      }
      value={
        isMultilineEdit ? (
          <Textarea
            {...editorProps}
            variant="code"
            className="block max-h-[7lh] min-h-0 resize-none [field-sizing:content]"
          />
        ) : isEditing ? (
          <Input {...editorProps} variant="code" density="compact" />
        ) : (
          <button
            type="button"
            disabled={anySaving}
            onClick={startEdit}
            title={value || undefined}
            className={`block w-full truncate text-left text-xs text-muted-foreground hover:text-foreground disabled:pointer-events-none disabled:opacity-60 ${
              value ? 'font-mono' : ''
            }`}
          >
            {value || t('settings.project.env.emptyPlain', 'Empty')}
          </button>
        )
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
      below={reservedText && <p className="text-xs text-destructive">{reservedText}</p>}
    />
  )
}
