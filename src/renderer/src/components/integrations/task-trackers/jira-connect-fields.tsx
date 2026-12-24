import { useId } from 'react'
import { Lock } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { useFieldError } from '@/components/ui/field-error'
import { useTranslate } from '@/i18n/use-translate'
import { JiraConnectCredentialGuide } from './jira-connect-credential-guide'

export function JiraSiteUrlField({
  isServer,
  value,
  error,
  disabled,
  onChange
}: {
  isServer: boolean
  value: string
  error: ReturnType<typeof useFieldError>
  disabled: boolean
  onChange: (value: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const id = useId()
  return (
    <div className="space-y-2">
      <Label htmlFor={id} variant="dialog-field">
        {isServer
          ? t('auto.components.jira.connect.dialog.3489e186d6', 'Jira site URL')
          : t('auto.components.jira.connect.dialog.e176f9d0c5', 'Jira Cloud site URL')}
      </Label>
      <Input
        id={id}
        autoFocus
        placeholder={
          isServer
            ? t('auto.components.jira.connect.dialog.cbc27fa599', 'https://jira.example.com')
            : t('auto.components.jira.connect.dialog.70fcd360c4', 'https://example.atlassian.net')
        }
        {...error.props}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
      />
      {error.hint}
    </div>
  )
}

export function JiraCredentialHelp({
  isServer,
  isServerBasic,
  supportsScopedTokens,
  storageCopy,
  onUseOAuth,
  disabled
}: {
  isServer: boolean
  isServerBasic: boolean
  supportsScopedTokens: boolean
  storageCopy: string
  onUseOAuth?: () => void
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <JiraConnectCredentialGuide
        isServer={isServer}
        isServerBasic={isServerBasic}
        supportsScopedTokens={supportsScopedTokens}
      />
      <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground/70">
        <Lock className="size-3 shrink-0 text-muted-foreground opacity-70 forced-colors:opacity-100" />
        {storageCopy}
      </p>
      {onUseOAuth ? (
        <Button
          type="button"
          variant="link"
          size="inline"
          className="self-start"
          disabled={disabled}
          onClick={onUseOAuth}
        >
          {t('jira.oauth.signIn', 'Sign in with Atlassian')}
        </Button>
      ) : null}
    </>
  )
}
