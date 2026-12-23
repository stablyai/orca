import type React from 'react'
import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'

/** Names a secret and gives it a value; `name` is fixed when an existing one gets a new value. */
export function QuiboSecretForm({
  name: fixedName,
  taken,
  saving,
  onSave,
  onCancel
}: {
  name?: string
  taken: readonly string[]
  saving: boolean
  onSave: (name: string, value: string) => void
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  const [typedName, setTypedName] = useState('')
  const [value, setValue] = useState('')
  const name = fixedName ?? typedName
  const repeated = !fixedName && taken.includes(name)
  return (
    <form
      data-settings-row=""
      data-testid="quibo-secret-form"
      className="flex flex-wrap items-end gap-3 py-3"
      onSubmit={(event) => {
        event.preventDefault()
        if (name && value && !repeated && !saving) {
          onSave(name, value)
        }
      }}
    >
      <div className="grid min-w-0 grow basis-48 gap-1.5">
        <Label htmlFor={`${id}-name`} variant="settings">
          {t('quibo.shell.secrets.name', 'Name')}
        </Label>
        <Input
          id={`${id}-name`}
          autoFocus={!fixedName}
          autoComplete="off"
          spellCheck={false}
          variant="code"
          placeholder={t('quibo.shell.secrets.namePlaceholder', 'SECRET_NAME')}
          value={name}
          disabled={Boolean(fixedName) || saving}
          aria-invalid={repeated || undefined}
          onChange={({ target }) =>
            setTypedName(target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ''))
          }
        />
      </div>
      <div className="grid min-w-0 grow-[2] basis-56 gap-1.5">
        <Label htmlFor={`${id}-value`} variant="settings">
          {t('quibo.shell.secrets.value', 'Value')}
        </Label>
        {/* A password field would drop the line breaks of a pasted key. */}
        <Textarea
          id={`${id}-value`}
          autoFocus={Boolean(fixedName)}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          rows={1}
          variant="code"
          className="block max-h-24 min-h-9 [-webkit-text-security:disc]"
          value={value}
          disabled={saving}
          onChange={({ target }) => setValue(target.value)}
        />
      </div>
      <div className="flex gap-2">
        <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={onCancel}>
          {t('quibo.shell.secrets.cancel', 'Cancel')}
        </Button>
        <Button type="submit" size="sm" disabled={!name || !value || repeated || saving}>
          {saving
            ? t('quibo.shell.secrets.saving', 'Saving…')
            : t('quibo.shell.secrets.save', 'Save')}
        </Button>
      </div>
      {repeated ? (
        <p role="alert" className="w-full text-xs text-destructive">
          {t('quibo.shell.secrets.taken', 'There is already a secret with this name.')}
        </p>
      ) : null}
    </form>
  )
}
