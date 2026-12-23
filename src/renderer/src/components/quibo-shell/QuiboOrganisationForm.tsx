import type React from 'react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { useFieldError } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { OrganisationDraft } from '../../../../shared/quibo/organisation-entries'
import { saveOrganisation, type SaveOrganisationResult } from './quibo-organisation-settings'

const ADDRESS_EXAMPLE = 'http://127.0.0.1:7741'
const TOKEN_FILE_EXAMPLE = '~/.config/quibo/engine.token'

type Failure = Extract<SaveOrganisationResult, { ok: false }>
type Field = keyof OrganisationDraft

function describeFailure(failure: Failure, t: Translate): { field: Field | null; text: string } {
  switch (failure.problem) {
    case 'name-missing':
      return {
        field: 'name',
        text: t('quibo.shell.onboarding.nameMissing', 'Enter the name of the organisation.')
      }
    case 'name-taken':
      return {
        field: 'name',
        text: t(
          'quibo.shell.onboarding.nameTaken',
          'This computer already has an organisation with this name.'
        )
      }
    case 'address-invalid':
      return {
        field: 'engineUrl',
        text: t(
          'quibo.shell.onboarding.addressInvalid',
          'Enter an address that starts with http:// or https://, without a password or token in it.'
        )
      }
    case 'address-taken':
      return {
        field: 'engineUrl',
        text: t(
          'quibo.shell.onboarding.addressTaken',
          'Another organisation on this computer already uses this engine.'
        )
      }
    case 'token-file-missing':
      return {
        field: 'engineTokenFile',
        text: t('quibo.shell.onboarding.tokenFileMissing', 'Enter the path of your token file.')
      }
    case 'token-file-not-a-path':
      return {
        field: 'engineTokenFile',
        text: t(
          'quibo.shell.onboarding.tokenFileNotPath',
          'Enter the full path of the file, not the token itself. It starts with ~/, / or a drive such as C:\\.'
        )
      }
    case 'list-unreadable':
      return {
        field: null,
        text: t(
          'quibo.shell.onboarding.listUnreadable',
          'The saved list of organisations is not valid, so nothing was changed. Correct it in Settings > Plugins > Quibo Factory.'
        )
      }
    case 'unavailable':
      return {
        field: null,
        text: t(
          'quibo.shell.onboarding.settingsUnavailable',
          'Could not read the saved organisations, so nothing was changed. Try again.'
        )
      }
    case 'refused':
      return {
        field: null,
        text: t('quibo.shell.onboarding.saveRefused', 'Not saved: {{reason}}', {
          reason: failure.reason
        })
      }
  }
}

function FormField({
  id,
  label,
  hint,
  error,
  ...input
}: {
  id: string
  label: string
  hint: string
  error: string | null
} & React.ComponentProps<typeof Input>): React.JSX.Element {
  const field = useFieldError(error)
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} autoComplete="off" spellCheck={false} {...input} {...field.props} />
      {field.hint ?? <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}

/** Saves an organisation's connection on this computer, all fields at once. */
export function QuiboOrganisationForm({
  draft,
  onChange,
  replaces,
  onSaved,
  onCancel
}: {
  draft: OrganisationDraft
  onChange: (draft: OrganisationDraft) => void
  /** The saved organisation to change; without it a new one is added. */
  replaces?: string
  onSaved: (name: string) => void
  onCancel?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<Failure | null>(null)
  const problem = failure && describeFailure(failure, t)
  const submit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    setSaving(true)
    const result = await saveOrganisation(draft, replaces)
    setSaving(false)
    if (result.ok) {
      onSaved(draft.name.trim())
    } else {
      setFailure(result)
    }
  }
  const field = (key: Field) => ({
    id: `quibo-organisation-${key}`,
    value: draft[key],
    disabled: saving,
    error: problem?.field === key ? problem.text : null,
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
      setFailure(null)
      onChange({ ...draft, [key]: event.target.value })
    }
  })
  return (
    <form
      data-testid="quibo-organisation-form"
      className="flex flex-col gap-4"
      onSubmit={(event) => void submit(event)}
    >
      <FormField
        {...field('name')}
        label={t('quibo.shell.onboarding.nameLabel', 'Organisation name')}
        hint={t('quibo.shell.onboarding.nameHint', 'How it appears in Quibo on this computer.')}
      />
      <FormField
        {...field('engineUrl')}
        label={t('quibo.shell.onboarding.addressLabel', 'Engine address')}
        placeholder={ADDRESS_EXAMPLE}
        hint={t(
          'quibo.shell.onboarding.addressHint',
          'The engine is the program that keeps the organisation’s tickets.'
        )}
      />
      <FormField
        {...field('engineTokenFile')}
        label={t('quibo.shell.onboarding.tokenFileLabel', 'Token file')}
        placeholder={TOKEN_FILE_EXAMPLE}
        hint={t(
          'quibo.shell.onboarding.tokenFileHint',
          'The path of the file that holds your token, readable only by you. Quibo saves the path, never the token.'
        )}
      />
      {problem && problem.field === null ? (
        <p role="alert" className="text-xs break-words text-destructive">
          {problem.text}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? <LoadingSpinner className="size-3.5" /> : null}
          {replaces === undefined
            ? t('quibo.shell.onboarding.connect', 'Connect organisation')
            : t('quibo.shell.onboarding.saveChanges', 'Save changes')}
        </Button>
        {onCancel ? (
          <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={onCancel}>
            {t('quibo.shell.onboarding.cancel', 'Cancel')}
          </Button>
        ) : null}
      </div>
    </form>
  )
}
