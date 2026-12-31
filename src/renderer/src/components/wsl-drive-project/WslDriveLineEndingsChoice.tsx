import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'

/** Gives WSL Git the line endings Git for Windows uses. */
export function WslDriveLineEndingsChoice({
  id,
  checked,
  disabled = false,
  onChange
}: {
  id: string
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex items-start gap-2">
      <Checkbox
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(value) => onChange(value === true)}
      />
      <Label htmlFor={id}>
        {t(
          'wslDriveProject.lineEndings',
          'Also set core.autocrlf in this repo, so git in WSL terminals stops showing every file as changed.'
        )}
      </Label>
    </div>
  )
}
