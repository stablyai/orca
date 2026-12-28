import { useFieldError } from '@/components/ui/field-error'
import React, { useId } from 'react'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import type { CloneFolderOverride } from './use-clone-folder-override'

export function CloneFolderNameField({
  attempted,
  cloneFolder,
  disabled,
  onChange,
  onKeyDown
}: {
  attempted: boolean
  cloneFolder: CloneFolderOverride
  disabled: boolean
  onChange: (name: string) => void
  onKeyDown?: (event: React.KeyboardEvent<HTMLInputElement>) => void
}): React.JSX.Element {
  const t = useTranslate()
  const error = useFieldError(attempted && !cloneFolder.name.trim())
  const folderNameFieldId = useId()
  return (
    <div className="space-y-1">
      <label htmlFor={folderNameFieldId} className="text-[11px] font-medium text-muted-foreground">
        {t('auto.components.sidebar.AddRepoSteps.cloneFolderName', 'Folder name')}
      </label>
      <Input
        id={folderNameFieldId}
        {...error.props}
        value={cloneFolder.name}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        spellCheck={false}
        disabled={disabled}
        autoFocus
      />
      {error.hint}
      <p className="text-[11px] text-muted-foreground">
        {cloneFolder.taken.reason === 'other-repository'
          ? t(
              'auto.components.sidebar.AddRepoSteps.cloneFolderTakenByRepo',
              '"{{value0}}" in this folder is already a different repository, so this clone needs its own folder.',
              { value0: cloneFolder.taken.folderName }
            )
          : t(
              'auto.components.sidebar.AddRepoSteps.cloneFolderNotEmpty',
              '"{{value0}}" already exists in this folder, so this clone needs its own folder.',
              { value0: cloneFolder.taken.folderName }
            )}
      </p>
    </div>
  )
}
