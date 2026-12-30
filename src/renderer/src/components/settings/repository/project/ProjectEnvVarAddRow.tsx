import { Check, X } from 'lucide-react'
import { useFieldError } from '@/components/ui/field-error'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { ProjectKeyValueRow } from './ProjectKeyValueRow'

type ProjectEnvVarAddRowProps = {
  newKey: string
  newValue: string
  isSaving: boolean
  fieldError: string | null
  keyInputRef: React.RefObject<HTMLInputElement | null>
  valueInputRef: React.RefObject<HTMLInputElement | null>
  onKeyChange: (next: string) => void
  onValueChange: (next: string) => void
  onPasteDotenv: (text: string) => void
  onSubmit: (keepOpen: boolean) => void
  onCancel: () => void
}

export function ProjectEnvVarAddRow({
  newKey,
  newValue,
  isSaving,
  fieldError,
  keyInputRef,
  valueInputRef,
  onKeyChange,
  onValueChange,
  onPasteDotenv,
  onSubmit,
  onCancel
}: ProjectEnvVarAddRowProps): React.JSX.Element {
  const t = useTranslate()
  const keyField = useFieldError(fieldError, 'text-2xs text-destructive')
  // The fields keep the keyboard during a save, and the row has to stay for its error.
  const cancelUnlessSaving = (): void => {
    if (!isSaving) {
      onCancel()
    }
  }

  return (
    <ProjectKeyValueRow
      label={
        <Input
          ref={keyInputRef}
          value={newKey}
          readOnly={isSaving}
          autoFocus
          {...keyField.props}
          onChange={(e) => onKeyChange(e.target.value.toUpperCase())}
          onPaste={(e) => {
            const pasted = e.clipboardData.getData('text')
            if (!isSaving && (pasted.includes('=') || pasted.includes('\n'))) {
              e.preventDefault()
              onPasteDotenv(pasted)
            }
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              valueInputRef.current?.focus()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              cancelUnlessSaving()
            }
          }}
          placeholder={t('settings.project.env.keyPlaceholder', 'ENV_NAME')}
          variant="code"
          density="compact"
        />
      }
      value={
        <Input
          ref={valueInputRef}
          value={newValue}
          readOnly={isSaving}
          onChange={(e) => onValueChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              onSubmit(true)
            } else if (e.key === 'Escape') {
              e.preventDefault()
              cancelUnlessSaving()
            }
          }}
          placeholder={t('settings.project.env.valuePlaceholder', 'Value')}
          variant="code"
          density="compact"
        />
      }
      actions={
        <>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            disabled={isSaving}
            aria-label={t('common.save', 'Save')}
            onClick={() => onSubmit(false)}
          >
            <Check className="size-3.5" />
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            disabled={isSaving}
            aria-label={t('common.cancel', 'Cancel')}
            onClick={onCancel}
          >
            <X className="size-3.5" />
          </Button>
        </>
      }
      below={keyField.hint}
    />
  )
}
