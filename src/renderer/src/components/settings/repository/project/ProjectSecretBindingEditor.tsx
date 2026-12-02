import { useState } from 'react'
import type { ProjectSecretConnectorsConfig } from '../../../../../../shared/project/project-types'
import type { ProjectSecretProviderKind } from '../../../../../../shared/project/secrets/project-secret-types'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../../ui/select'

export type SecretBindingSaveInput = Parameters<typeof window.api.projects.setSecretBinding>[0]

type ProjectSecretBindingEditorProps = {
  projectId: string
  secretName: string
  connectors?: ProjectSecretConnectorsConfig
  initialKind?: ProjectSecretProviderKind
  onCancel: () => void
  onSave: (input: SecretBindingSaveInput) => Promise<void>
}

type SelectableSecretProviderKind = Exclude<ProjectSecretProviderKind, 'host-env'>

function toProviderKind(v: string): SelectableSecretProviderKind {
  return v === 'aws-secrets-manager' || v === 'onepassword' ? v : 'host-vault'
}

export function ProjectSecretBindingEditor({
  projectId,
  secretName,
  connectors,
  initialKind,
  onCancel,
  onSave
}: ProjectSecretBindingEditorProps): React.JSX.Element {
  const t = useTranslate()
  const awsConnected = connectors?.awsSecretsManager?.enabled === true
  const opConnected = connectors?.onepassword?.enabled === true

  const defaultKind: SelectableSecretProviderKind =
    initialKind === 'aws-secrets-manager' && awsConnected
      ? 'aws-secrets-manager'
      : initialKind === 'onepassword' && opConnected
        ? 'onepassword'
        : 'host-vault'

  const [providerKind, setProviderKind] = useState<SelectableSecretProviderKind>(defaultKind)
  const [primaryInput, setPrimaryInput] = useState('')
  const [awsJsonKey, setAwsJsonKey] = useState('')
  const [awsRegion, setAwsRegion] = useState(connectors?.awsSecretsManager?.region ?? '')
  const [saving, setSaving] = useState(false)

  const canSave = !saving && primaryInput.trim().length > 0

  const handleSubmit = (): void => {
    if (!canSave) {
      return
    }
    setSaving(true)
    const input: SecretBindingSaveInput =
      providerKind === 'host-vault'
        ? { projectId, name: secretName, kind: 'host-vault', literalValue: primaryInput }
        : providerKind === 'aws-secrets-manager'
          ? {
              projectId,
              name: secretName,
              kind: 'aws-secrets-manager',
              secretId: primaryInput.trim(),
              ...(awsJsonKey.trim() ? { jsonKey: awsJsonKey.trim() } : {}),
              ...(awsRegion.trim() ? { region: awsRegion.trim() } : {}),
              ...(connectors?.awsSecretsManager?.localProfile
                ? { profile: connectors.awsSecretsManager.localProfile }
                : {})
            }
          : {
              projectId,
              name: secretName,
              kind: 'onepassword',
              reference: primaryInput.trim(),
              ...(connectors?.onepassword?.account
                ? { account: connectors.onepassword.account }
                : {})
            }

    void onSave(input).then(
      () => setSaving(false),
      () => setSaving(false)
    )
  }

  const primaryLabel =
    providerKind === 'host-vault'
      ? t('settings.project.secrets.valueLabel', 'Secret value')
      : providerKind === 'aws-secrets-manager'
        ? t('settings.project.secrets.awsSecretIdLabel', 'Secret name or ARN')
        : t('settings.project.secrets.opRefLabel', '1Password secret reference')

  const primaryPlaceholder =
    providerKind === 'host-vault'
      ? t('settings.project.secrets.placeholderVault', 'Enter secret value (stored locally)')
      : providerKind === 'aws-secrets-manager'
        ? t(
            'settings.project.secrets.placeholderAws',
            'prod/app/secrets or arn:aws:secretsmanager:…'
          )
        : connectors?.onepassword?.vault
          ? `op://${connectors.onepassword.vault}/item/field`
          : t('settings.project.secrets.placeholderOnePassword', 'op://vault/item/field')

  return (
    <div className="ml-11 space-y-3 rounded-lg border border-border bg-muted/30 p-3.5">
      <div className="space-y-1.5">
        <Label variant="dialog-field">
          {t('settings.project.secrets.sourceLabel', 'Secret source')}
        </Label>
        <Select value={providerKind} onValueChange={(v) => setProviderKind(toProviderKind(v))}>
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="host-vault">
              {t('settings.project.secrets.providerVaultLocal', 'Host vault (local)')}
            </SelectItem>
            <SelectItem value="aws-secrets-manager" disabled={!awsConnected}>
              {awsConnected
                ? t('settings.project.secrets.providerAws', 'AWS Secrets Manager')
                : t(
                    'settings.project.secrets.providerAwsDisabled',
                    'AWS Secrets Manager — connect above'
                  )}
            </SelectItem>
            <SelectItem value="onepassword" disabled={!opConnected}>
              {opConnected
                ? t('settings.project.secrets.providerOnePassword', '1Password')
                : t('settings.project.secrets.providerOpDisabled', '1Password — connect above')}
            </SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="space-y-1.5">
        <Label variant="dialog-field">{primaryLabel}</Label>
        <Input
          type={providerKind === 'host-vault' ? 'password' : 'text'}
          value={primaryInput}
          onChange={(e) => setPrimaryInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              handleSubmit()
            }
          }}
          placeholder={primaryPlaceholder}
        />
      </div>

      {providerKind === 'aws-secrets-manager' ? (
        <div className="grid grid-cols-2 gap-2.5">
          <div className="space-y-1.5">
            <Label variant="dialog-field">
              {t('settings.project.secrets.placeholderAwsJsonKey', 'JSON key (optional)')}
            </Label>
            <Input
              value={awsJsonKey}
              onChange={(e) => setAwsJsonKey(e.target.value)}
              placeholder={secretName}
            />
          </div>
          <div className="space-y-1.5">
            <Label variant="dialog-field">
              {t('settings.project.secrets.placeholderAwsRegion', 'AWS region (optional)')}
            </Label>
            <Input
              value={awsRegion}
              onChange={(e) => setAwsRegion(e.target.value)}
              placeholder={t('settings.project.connectors.awsRegionPlaceholder', 'us-east-1')}
            />
          </div>
        </div>
      ) : null}

      <div className="flex items-center justify-end gap-2 pt-1">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          {t('common.cancel', 'Cancel')}
        </Button>
        <Button type="button" size="sm" disabled={!canSave} onClick={handleSubmit}>
          {t('common.save', 'Save')}
        </Button>
      </div>
    </div>
  )
}
