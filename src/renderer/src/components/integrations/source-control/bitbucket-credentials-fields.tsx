import { useId } from 'react'
import { DialogDisclosure } from '@/components/ui/dialog-parts'
import type { useFieldError } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { useTranslate } from '@/i18n/use-translate'
import type { BitbucketAuthMode } from '#shared/bitbucket/bitbucket-credentials'

// Only the fields that are no secret; the dialog itself draws the token inputs.

export function BitbucketAuthModeToggle({
  authMode,
  disabled,
  onChange
}: {
  authMode: BitbucketAuthMode
  disabled: boolean
  onChange: (value: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      className="w-fit"
      value={authMode}
      disabled={disabled}
      onValueChange={onChange}
      aria-label={t(
        'auto.components.settings.bitbucket.credentials.dialog.authModeLabel',
        'Bitbucket authentication method'
      )}
    >
      <ToggleGroupItem value="basic" className="h-8 px-3 text-xs">
        {t('auto.components.settings.bitbucket.credentials.dialog.modeBasic', 'Email & API token')}
      </ToggleGroupItem>
      <ToggleGroupItem value="token" className="h-8 px-3 text-xs">
        {t('auto.components.settings.bitbucket.credentials.dialog.modeToken', 'Access token')}
      </ToggleGroupItem>
    </ToggleGroup>
  )
}

export function BitbucketEmailField({
  email,
  error,
  disabled,
  onChange
}: {
  email: string
  error: ReturnType<typeof useFieldError>
  disabled: boolean
  onChange: (email: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const emailId = useId()
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={emailId} variant="dialog-field">
        {t('components.settings.bitbucket.credentials.dialog.atlassianEmail', 'Atlassian email')}
      </Label>
      <Input
        id={emailId}
        autoFocus
        type="email"
        placeholder={t(
          'auto.components.settings.bitbucket.credentials.dialog.emailPlaceholder',
          'you@example.com'
        )}
        {...error.props}
        value={email}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
      />
      {error.hint}
    </div>
  )
}

export function BitbucketBaseUrlField({
  baseUrl,
  savedBaseUrl,
  disabled,
  onChange
}: {
  baseUrl: string
  savedBaseUrl: string | null | undefined
  disabled: boolean
  onChange: (baseUrl: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const baseUrlId = useId()
  return (
    <DialogDisclosure
      // Why open: a saved custom URL must stay visible, or editing it is a hidden step.
      defaultOpen={Boolean(savedBaseUrl?.trim())}
      variant="plain"
      label={t('components.settings.bitbucket.credentials.dialog.apiBaseUrl', 'API base URL')}
    >
      <Input
        id={baseUrlId}
        aria-label={t(
          'components.settings.bitbucket.credentials.dialog.apiBaseUrl',
          'API base URL'
        )}
        placeholder={t(
          'auto.components.settings.bitbucket.credentials.dialog.baseUrlPlaceholder',
          'https://api.bitbucket.org/2.0'
        )}
        value={baseUrl}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
      />
    </DialogDisclosure>
  )
}
