import { useFieldError } from '@/components/ui/field-error'
import { Eye, EyeOff } from 'lucide-react'
import {
  BITWARDEN_ITEM_ID_RE,
  type ProjectSecretProviderKind
} from '#shared/project/secrets/project-secret-types'
import type { ProjectSecretConnectorsConfig } from '../../../../../../shared/project/project-types'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { DialogDisclosure } from '../../../ui/dialog-parts'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { ProjectValueField } from './ProjectValueField'

type SelectableSecretProviderKind = Exclude<ProjectSecretProviderKind, 'host-env'>

type ProjectSecretBindingFieldsProps = {
  isCreate: boolean
  providerKind: SelectableSecretProviderKind
  normalizedName: string
  connectors?: ProjectSecretConnectorsConfig
  primaryInput: string
  sessionKey: string
  onSessionKeyChange: (value: string) => void
  attempted: boolean
  primaryInputRef: React.RefObject<HTMLInputElement | null>
  revealValue: boolean
  awsJsonKey: string
  awsRegion: string
  saving: boolean
  missing: boolean
  isWhitespaceOnly: boolean
  opReferenceValid: boolean
  onPrimaryInputChange: (value: string) => void
  onSubmit: () => void
  onToggleReveal: () => void
  onAwsJsonKeyChange: (value: string) => void
  onAwsRegionChange: (value: string) => void
  onRequestProviderSetup: (provider: 'aws' | 'onepassword') => void
}

type BitwardenFieldsProps = Pick<
  ProjectSecretBindingFieldsProps,
  | 'isCreate'
  | 'primaryInput'
  | 'primaryInputRef'
  | 'onPrimaryInputChange'
  | 'sessionKey'
  | 'onSessionKeyChange'
  | 'attempted'
  | 'saving'
>

function BitwardenFields({
  isCreate,
  primaryInput,
  primaryInputRef,
  onPrimaryInputChange,
  sessionKey,
  onSessionKeyChange,
  attempted,
  saving
}: BitwardenFieldsProps): React.JSX.Element {
  const t = useTranslate()
  const itemError = useFieldError(
    attempted && !BITWARDEN_ITEM_ID_RE.test(primaryInput.trim())
      ? t('settings.project.secrets.bitwardenInvalidId', 'Enter a Bitwarden login item UUID.')
      : null
  )
  const sessionError = useFieldError(attempted && !sessionKey.trim())
  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor="secret-bw-id" variant="dialog-field">
          {t('settings.project.secrets.bitwardenId', 'Login item ID')}
        </Label>
        <Input
          ref={primaryInputRef}
          id="secret-bw-id"
          aria-required="true"
          value={primaryInput}
          autoFocus={!isCreate}
          disabled={saving}
          {...itemError.props}
          onChange={(e) => onPrimaryInputChange(e.target.value)}
          variant="code"
        />
        {itemError.hint}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="secret-bw-session" variant="dialog-field">
          {t('settings.project.secrets.bitwardenSession', 'Bitwarden session key')}
        </Label>
        <Input
          id="secret-bw-session"
          aria-required="true"
          type="password"
          autoComplete="off"
          value={sessionKey}
          disabled={saving}
          {...sessionError.props}
          onChange={(e) => onSessionKeyChange(e.target.value)}
          variant="code"
        />
        {sessionError.hint}
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.project.secrets.bitwardenHelp',
            'Run bw unlock --raw on this host and paste the key here. Orca encrypts the key on this host and passes only the login password to the project.'
          )}
        </p>
      </div>
    </div>
  )
}

export function ProjectSecretBindingFields({
  isCreate,
  providerKind,
  normalizedName,
  connectors,
  primaryInput,
  primaryInputRef,
  revealValue,
  awsJsonKey,
  awsRegion,
  saving,
  missing,
  isWhitespaceOnly,
  opReferenceValid,
  onPrimaryInputChange,
  onSubmit,
  onToggleReveal,
  onAwsJsonKeyChange,
  onAwsRegionChange,
  onRequestProviderSetup,
  ...bitwarden
}: ProjectSecretBindingFieldsProps): React.JSX.Element {
  const t = useTranslate()
  const awsConnected = connectors?.awsSecretsManager?.enabled === true
  const opConnected = connectors?.onepassword?.enabled === true
  const required = useFieldError(missing && !(providerKind === 'host-vault' && isWhitespaceOnly))
  const trimmedPrimary = primaryInput.trim()

  if (providerKind === 'bitwarden') {
    return (
      <BitwardenFields
        {...bitwarden}
        isCreate={isCreate}
        primaryInput={primaryInput}
        primaryInputRef={primaryInputRef}
        onPrimaryInputChange={onPrimaryInputChange}
        saving={saving}
      />
    )
  }

  if (providerKind === 'host-vault') {
    return (
      <div className="space-y-1.5">
        <Label htmlFor="secret-vault-value" variant="dialog-field">
          {isCreate
            ? t('settings.project.secrets.valueOptionalLabel', 'Value (optional)')
            : t('settings.project.secrets.sourceValue', 'Value')}
        </Label>
        <div className="relative flex items-center">
          <ProjectValueField
            fieldRef={primaryInputRef}
            id="secret-vault-value"
            hidden={!revealValue}
            value={primaryInput}
            autoFocus={!isCreate}
            disabled={saving}
            aria-invalid={isWhitespaceOnly}
            {...required.props}
            onValueChange={onPrimaryInputChange}
            onSubmit={onSubmit}
            placeholder={t('settings.project.secrets.placeholderVaultShort', 'Paste secret value')}
            adornment="trailing"
          />
          <Button
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            className="absolute top-1.5 right-1.5 [textarea~&]:right-3.5"
            aria-label={
              revealValue
                ? t('settings.project.secrets.hideValue', 'Hide value')
                : t('settings.project.secrets.showValue', 'Show value')
            }
            onClick={onToggleReveal}
          >
            {revealValue ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
          </Button>
        </div>
        {required.hint}
        {isWhitespaceOnly ? (
          <p className="text-2xs text-destructive">
            {t(
              'settings.project.secrets.whitespaceValueError',
              'Secret value cannot be only spaces.'
            )}
          </p>
        ) : null}
      </div>
    )
  }

  if (providerKind === 'aws-secrets-manager') {
    if (!awsConnected) {
      return (
        <div className="flex items-center justify-between gap-3 py-2">
          <p className="text-xs text-muted-foreground">
            {t(
              'settings.project.secrets.awsNotSetup',
              "AWS Secrets Manager isn't set up for this project."
            )}
          </p>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => onRequestProviderSetup('aws')}
          >
            {t('settings.project.secrets.setupAws', 'Set up AWS')}
          </Button>
        </div>
      )
    }

    return (
      <div className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor="secret-aws-id" variant="dialog-field">
            {t('settings.project.secrets.awsSecretIdLabel', 'Secret name or ARN')}
          </Label>
          <Input
            ref={primaryInputRef}
            id="secret-aws-id"
            {...required.props}
            value={primaryInput}
            autoFocus={!isCreate}
            disabled={saving}
            onChange={(e) => onPrimaryInputChange(e.target.value)}
            placeholder={t(
              'settings.project.secrets.placeholderAws',
              'prod/app/secrets or arn:aws:secretsmanager:…'
            )}
            variant="code"
          />
        </div>

        {required.hint}
        <DialogDisclosure
          variant="plain"
          status="muted"
          label={t('settings.project.secrets.optionsLabel', 'Options')}
        >
          <div className="grid grid-cols-2 gap-2.5">
            <div className="space-y-1.5">
              <Label htmlFor="secret-aws-json-key" variant="dialog-field">
                {t('settings.project.secrets.placeholderAwsJsonKey', 'JSON key (optional)')}
              </Label>
              <Input
                id="secret-aws-json-key"
                value={awsJsonKey}
                disabled={saving}
                onChange={(e) => onAwsJsonKeyChange(e.target.value)}
                placeholder={
                  normalizedName || t('settings.project.secrets.addPlaceholder', 'DATABASE_URL')
                }
                variant="code"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="secret-aws-region" variant="dialog-field">
                {t('settings.project.secrets.placeholderAwsRegion', 'AWS region (optional)')}
              </Label>
              <Input
                id="secret-aws-region"
                value={awsRegion}
                disabled={saving}
                onChange={(e) => onAwsRegionChange(e.target.value)}
                placeholder={
                  connectors?.awsSecretsManager?.region ||
                  t('settings.project.connectors.awsRegionPlaceholder', 'us-east-1')
                }
                variant="code"
              />
            </div>
          </div>
        </DialogDisclosure>
      </div>
    )
  }

  if (!opConnected) {
    return (
      <div className="flex items-center justify-between gap-3 py-2">
        <p className="text-xs text-muted-foreground">
          {t('settings.project.secrets.opNotSetup', "1Password isn't set up for this project.")}
        </p>
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => onRequestProviderSetup('onepassword')}
        >
          {t('settings.project.secrets.setupOp', 'Set up 1Password')}
        </Button>
      </div>
    )
  }

  return (
    <div className="space-y-1.5">
      <Label htmlFor="secret-op-ref" variant="dialog-field">
        {t('settings.project.secrets.opRefLabelShort', 'Secret reference')}
      </Label>
      <Input
        ref={primaryInputRef}
        id="secret-op-ref"
        value={primaryInput}
        autoFocus={!isCreate}
        disabled={saving}
        aria-invalid={trimmedPrimary.length > 0 && !opReferenceValid}
        {...required.props}
        onChange={(e) => onPrimaryInputChange(e.target.value)}
        placeholder={
          connectors?.onepassword?.vault
            ? t(
                'settings.project.secrets.placeholderOnePasswordVault',
                'op://{{vault}}/item/field',
                { vault: connectors.onepassword.vault }
              )
            : t('settings.project.secrets.placeholderOnePassword', 'op://vault/item/field')
        }
        variant="code"
      />
      {required.hint}
      {trimmedPrimary.length > 0 && !opReferenceValid ? (
        <p className="text-2xs text-destructive">
          {t('settings.project.secrets.opRefFormatHint', 'Use op://<vault>/<item>/<field>')}
        </p>
      ) : null}
    </div>
  )
}
