import { useFieldError } from '@/components/ui/field-error'
import { Eye, EyeOff } from 'lucide-react'
import type { ProjectSecretConnectorsConfig } from '../../../../../../shared/project/project-types'
import type { ProjectSecretProviderKind } from '../../../../../../shared/project/secrets/project-secret-types'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { DialogDisclosure } from '../../../ui/dialog-parts'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import type { SecretProviderDialogKind } from './ProjectSecretConnectorsSection'
import { ProjectValueField } from './ProjectValueField'

type SelectableSecretProviderKind = Exclude<ProjectSecretProviderKind, 'host-env'>
type InfisicalFields = { secretKey: string; environment: string; path: string }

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
  infisical: InfisicalFields
  infisicalIssues?: readonly { path: readonly PropertyKey[] }[]
  onInfisicalChange: (field: keyof InfisicalFields, value: string) => void
  saving: boolean
  missing: boolean
  isWhitespaceOnly: boolean
  opReferenceValid: boolean
  onPrimaryInputChange: (value: string) => void
  onSubmit: () => void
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
  infisical,
  infisicalIssues,
  onInfisicalChange,
  saving,
  missing,
  isWhitespaceOnly,
  opReferenceValid,
  onPrimaryInputChange,
  onSubmit,
  onToggleReveal,
  onAwsJsonKeyChange,
  onAwsRegionChange,
  onRequestProviderSetup
}: ProjectSecretBindingFieldsProps): React.JSX.Element {
  const t = useTranslate()
  const awsConnected = connectors?.awsSecretsManager?.enabled === true
  const opConnected = connectors?.onepassword?.enabled === true
  const required = useFieldError(missing && !(providerKind === 'host-vault' && isWhitespaceOnly))
  const trimmedPrimary = primaryInput.trim()
  const keyError = useFieldError(
    Boolean(infisical.secretKey.trim() || normalizedName) &&
      Boolean(infisicalIssues?.some((issue) => issue.path[0] === 'secretKey')) &&
      t('settings.project.infisical.invalidKey', 'Enter the key as it appears in Infisical.')
  )
  const environmentError = useFieldError(
    Boolean(infisicalIssues?.some((issue) => issue.path[0] === 'environment')) &&
      t(
        'settings.project.infisical.invalidEnvironment',
        'Enter the Infisical environment slug, such as dev.'
      )
  )
  const pathError = useFieldError(
    Boolean(infisicalIssues?.some((issue) => issue.path[0] === 'path')) &&
      t(
        'settings.project.infisical.invalidPath',
        'Start the folder path with /, for example /backend.'
      )
  )

  if (providerKind === 'infisical') {
    const config = connectors?.infisical
    if (!config?.enabled) {
      return (
        <div className="flex flex-wrap items-center justify-between gap-2 py-2">
          <p className="text-xs text-muted-foreground">
            {t('settings.project.infisical.notSetUp', 'Set up Infisical for this project first.')}
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onRequestProviderSetup('infisical')}
          >
            {t('settings.project.connectors.setUp', 'Set up')}
          </Button>
        </div>
      )
    }
    return (
      <div className="space-y-3">
        <div className="space-y-1">
          <Label htmlFor="infisical-binding-key" variant="dialog-field">
            {t('settings.project.infisical.key', 'Secret key in Infisical')}
          </Label>
          <Input
            id="infisical-binding-key"
            ref={primaryInputRef}
            autoFocus={!isCreate}
            autoComplete="off"
            spellCheck={false}
            variant="code"
            disabled={saving}
            value={infisical.secretKey}
            placeholder={normalizedName}
            onChange={(event) => onInfisicalChange('secretKey', event.target.value)}
            {...keyError.props}
            aria-describedby={['infisical-binding-key-help', keyError.props['aria-describedby']]
              .filter(Boolean)
              .join(' ')}
          />
          {keyError.hint}
          <p id="infisical-binding-key-help" className="text-xs text-muted-foreground">
            {t(
              'settings.project.infisical.keyHelp',
              'Leave blank if the key matches the Orca variable name.'
            )}
          </p>
        </div>
        <div className="space-y-1">
          <Label htmlFor="infisical-binding-environment" variant="dialog-field">
            {t('settings.project.infisical.environmentOverride', 'Environment (optional)')}
          </Label>
          <Input
            id="infisical-binding-environment"
            variant="code"
            disabled={saving}
            value={infisical.environment}
            placeholder={config.environment}
            onChange={(event) => onInfisicalChange('environment', event.target.value)}
            {...environmentError.props}
          />
          {environmentError.hint}
        </div>
        <div className="space-y-1">
          <Label htmlFor="infisical-binding-path" variant="dialog-field">
            {t('settings.project.infisical.pathOverride', 'Folder (optional)')}
          </Label>
          <Input
            id="infisical-binding-path"
            variant="code"
            disabled={saving}
            value={infisical.path}
            placeholder={config.path}
            onChange={(event) => onInfisicalChange('path', event.target.value)}
            {...pathError.props}
          />
          {pathError.hint}
        </div>
        <p className="text-xs text-muted-foreground">
          {t(
            'settings.project.infisical.defaultsHelp',
            'Leave fields blank to use the project’s default environment and folder.'
          )}
        </p>
      </div>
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
