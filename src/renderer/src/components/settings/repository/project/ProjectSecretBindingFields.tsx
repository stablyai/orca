import { useFieldError } from '@/components/ui/field-error'
import { Eye, EyeOff } from 'lucide-react'
import type { ProjectSecretConnectorsConfig } from '../../../../../../shared/project/project-types'
import type { ProjectSecretProviderKind } from '../../../../../../shared/project/secrets/project-secret-types'
import type { SecretProviderDialogKind } from './ProjectSecretConnectorsSection'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { DialogDisclosure } from '../../../ui/dialog-parts'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'

type SelectableSecretProviderKind = Exclude<ProjectSecretProviderKind, 'host-env'>

type ProjectSecretBindingFieldsProps = {
  isCreate: boolean
  providerKind: SelectableSecretProviderKind
  normalizedName: string
  connectors?: ProjectSecretConnectorsConfig
  primaryInput: string
  primaryInputRef: React.RefObject<HTMLInputElement | null>
  revealValue: boolean
  awsJsonKey: string
  awsRegion: string
  saving: boolean
  missing: boolean
  isWhitespaceOnly: boolean
  referenceValid: boolean
  onPrimaryInputChange: (value: string) => void
  onToggleReveal: () => void
  onAwsJsonKeyChange: (value: string) => void
  onAwsRegionChange: (value: string) => void
  onRequestProviderSetup: (provider: NonNullable<SecretProviderDialogKind>) => void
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
  referenceValid,
  onPrimaryInputChange,
  onToggleReveal,
  onAwsJsonKeyChange,
  onAwsRegionChange,
  onRequestProviderSetup
}: ProjectSecretBindingFieldsProps): React.JSX.Element {
  const t = useTranslate()
  const awsConnected = connectors?.awsSecretsManager?.enabled === true
  const isProton = providerKind === 'proton-pass'
  const connected = isProton ? connectors?.protonPass?.enabled : connectors?.onepassword?.enabled
  const required = useFieldError(missing && !(providerKind === 'host-vault' && isWhitespaceOnly))
  const trimmedPrimary = primaryInput.trim()

  if (providerKind === 'host-vault') {
    return (
      <div className="space-y-1.5">
        <Label htmlFor="secret-vault-value" variant="dialog-field">
          {isCreate
            ? t('settings.project.secrets.valueOptionalLabel', 'Value (optional)')
            : t('settings.project.secrets.sourceValue', 'Value')}
        </Label>
        <div className="relative flex items-center">
          <Input
            ref={primaryInputRef}
            id="secret-vault-value"
            type={revealValue ? 'text' : 'password'}
            value={primaryInput}
            autoFocus={!isCreate}
            disabled={saving}
            aria-invalid={isWhitespaceOnly}
            {...required.props}
            onChange={(e) => onPrimaryInputChange(e.target.value)}
            placeholder={t('settings.project.secrets.placeholderVaultShort', 'Paste secret value')}
            variant="code"
            adornment="trailing"
          />
          <Button
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            className="absolute right-1.5"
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

  if (!connected) {
    return (
      <div className="flex items-center justify-between gap-3 py-2">
        <p className="text-xs text-muted-foreground">
          {isProton
            ? t(
                'settings.project.secrets.protonNotSetup',
                "Proton Pass isn't set up for this project."
              )
            : t('settings.project.secrets.opNotSetup', "1Password isn't set up for this project.")}
        </p>
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => onRequestProviderSetup(isProton ? 'proton-pass' : 'onepassword')}
        >
          {isProton
            ? t('settings.project.secrets.setupProton', 'Set up Proton Pass')
            : t('settings.project.secrets.setupOp', 'Set up 1Password')}
        </Button>
      </div>
    )
  }

  return (
    <div className="space-y-1.5">
      <Label htmlFor="secret-manager-ref" variant="dialog-field">
        {t('settings.project.secrets.opRefLabelShort', 'Secret reference')}
      </Label>
      <Input
        ref={primaryInputRef}
        id="secret-manager-ref"
        value={primaryInput}
        autoFocus={!isCreate}
        disabled={saving}
        aria-invalid={trimmedPrimary.length > 0 && !referenceValid}
        aria-describedby={
          trimmedPrimary.length > 0 && !referenceValid ? 'secret-ref-hint' : undefined
        }
        {...required.props}
        onChange={(e) => onPrimaryInputChange(e.target.value)}
        placeholder={
          isProton
            ? t('settings.project.secrets.placeholderProton', 'pass://vault/item/field')
            : connectors?.onepassword?.vault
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
      {trimmedPrimary.length > 0 && !referenceValid ? (
        <p id="secret-ref-hint" role="alert" className="text-2xs text-destructive">
          {isProton
            ? t('settings.project.secrets.protonRefFormat', 'Use pass://vault/item/field')
            : t('settings.project.secrets.opRefFormatHint', 'Use op://<vault>/<item>/<field>')}
        </p>
      ) : null}
    </div>
  )
}
