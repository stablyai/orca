import { useState } from 'react'
import { Eye, EyeOff, Lock } from 'lucide-react'
import type { ProjectSecretConnectorsConfig } from '../../../../../../shared/project/project-types'
import type { ProjectSecretProviderKind } from '../../../../../../shared/project/secrets/project-secret-types'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'
import { DialogCancel, DialogDisclosure, DialogError } from '../../../ui/dialog-parts'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { ToggleGroup, ToggleGroupItem } from '../../../ui/toggle-group'
import { AwsBrandIcon, OnePasswordBrandIcon } from './SecretProviderIcons'

export type SecretBindingSaveInput = Parameters<typeof window.api.projects.setSecretBinding>[0]

type SelectableSecretProviderKind = Exclude<ProjectSecretProviderKind, 'host-env'>

type ProjectSecretBindingDialogProps = {
  open: boolean
  projectId: string
  secretName: string
  hostLabel: string
  hasExistingBinding: boolean
  connectors?: ProjectSecretConnectorsConfig
  initialKind?: ProjectSecretProviderKind
  onOpenChange: (open: boolean) => void
  onSave: (input: SecretBindingSaveInput) => Promise<void>
  onRequestProviderSetup: (provider: 'aws' | 'onepassword') => void
}

function toProviderKind(v: string): SelectableSecretProviderKind {
  return v === 'aws-secrets-manager' || v === 'onepassword' ? v : 'host-vault'
}

export function ProjectSecretBindingDialog({
  open,
  projectId,
  secretName,
  hostLabel,
  hasExistingBinding,
  connectors,
  initialKind,
  onOpenChange,
  onSave,
  onRequestProviderSetup
}: ProjectSecretBindingDialogProps): React.JSX.Element {
  const t = useTranslate()
  const awsConnected = connectors?.awsSecretsManager?.enabled === true
  const opConnected = connectors?.onepassword?.enabled === true

  const defaultKind: SelectableSecretProviderKind =
    initialKind === 'aws-secrets-manager'
      ? 'aws-secrets-manager'
      : initialKind === 'onepassword'
        ? 'onepassword'
        : 'host-vault'

  const [providerKind, setProviderKind] = useState<SelectableSecretProviderKind>(defaultKind)
  const [primaryInput, setPrimaryInput] = useState(() =>
    defaultKind === 'onepassword' && connectors?.onepassword?.vault
      ? `op://${connectors.onepassword.vault}/`
      : ''
  )
  const [revealValue, setRevealValue] = useState(false)
  const [awsJsonKey, setAwsJsonKey] = useState('')
  const [awsRegion, setAwsRegion] = useState(connectors?.awsSecretsManager?.region ?? '')
  const [saving, setSaving] = useState(false)
  const [errorText, setErrorText] = useState<string | null>(null)

  const handleKindChange = (nextRaw: string): void => {
    if (!nextRaw) {
      return
    }
    const next = toProviderKind(nextRaw)
    setProviderKind(next)
    setErrorText(null)
    if (next === 'onepassword' && !primaryInput.trim() && connectors?.onepassword?.vault) {
      setPrimaryInput(`op://${connectors.onepassword.vault}/`)
    } else if (next !== 'onepassword' && primaryInput.startsWith('op://')) {
      setPrimaryInput('')
    }
  }

  const providerNeedsSetup =
    (providerKind === 'aws-secrets-manager' && !awsConnected) ||
    (providerKind === 'onepassword' && !opConnected)

  const canSave = !saving && !providerNeedsSetup && primaryInput.trim().length > 0

  const handleSubmit = (event?: React.FormEvent): void => {
    event?.preventDefault()
    if (!canSave) {
      return
    }
    setSaving(true)
    setErrorText(null)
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
      () => {
        setSaving(false)
      },
      (error) => {
        setSaving(false)
        setErrorText(error instanceof Error ? error.message : String(error))
      }
    )
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent size="form" busy={saving}>
        <DialogHeader>
          <DialogTitle>
            {hasExistingBinding
              ? t('settings.project.secrets.editDialogTitle', 'Edit {{name}}', {
                  name: secretName
                })
              : t('settings.project.secrets.setDialogTitle', 'Set {{name}}', {
                  name: secretName
                })}
          </DialogTitle>
          <DialogDescription>
            {t('settings.project.secrets.savedOnHost', 'Saved on {{host}}', { host: hostLabel })}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label variant="dialog-field">
              {t('settings.project.secrets.sourceShort', 'Source')}
            </Label>
            <ToggleGroup
              type="single"
              variant="segmented-pill"
              value={providerKind}
              onValueChange={handleKindChange}
            >
              <ToggleGroupItem value="host-vault">
                <Lock className="size-3" />
                {t('settings.project.secrets.sourceValue', 'Value')}
              </ToggleGroupItem>
              <ToggleGroupItem value="aws-secrets-manager">
                <AwsBrandIcon className="size-3.5 text-status-warning-text" />
                {t('settings.project.secrets.providerAws', 'AWS Secrets Manager')}
              </ToggleGroupItem>
              <ToggleGroupItem value="onepassword">
                <OnePasswordBrandIcon className="size-3.5 text-primary" />
                {t('settings.project.secrets.providerOnePassword', '1Password')}
              </ToggleGroupItem>
            </ToggleGroup>
          </div>

          {providerKind === 'host-vault' ? (
            <div className="space-y-1.5">
              <Label htmlFor="secret-vault-value" variant="dialog-field">
                {t('settings.project.secrets.sourceValue', 'Value')}
              </Label>
              <div className="relative flex items-center">
                <Input
                  id="secret-vault-value"
                  type={revealValue ? 'text' : 'password'}
                  value={primaryInput}
                  autoFocus
                  disabled={saving}
                  onChange={(e) => setPrimaryInput(e.target.value)}
                  placeholder={t(
                    'settings.project.secrets.placeholderVaultShort',
                    'Paste secret value'
                  )}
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
                  onClick={() => setRevealValue((prev) => !prev)}
                >
                  {revealValue ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                </Button>
              </div>
            </div>
          ) : providerKind === 'aws-secrets-manager' ? (
            !awsConnected ? (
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
            ) : (
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <Label htmlFor="secret-aws-id" variant="dialog-field">
                    {t('settings.project.secrets.awsSecretIdLabel', 'Secret name or ARN')}
                  </Label>
                  <Input
                    id="secret-aws-id"
                    value={primaryInput}
                    autoFocus
                    disabled={saving}
                    onChange={(e) => setPrimaryInput(e.target.value)}
                    placeholder={t(
                      'settings.project.secrets.placeholderAws',
                      'prod/app/secrets or arn:aws:secretsmanager:…'
                    )}
                    variant="code"
                  />
                </div>

                <DialogDisclosure
                  variant="plain"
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
                        onChange={(e) => setAwsJsonKey(e.target.value)}
                        placeholder={secretName}
                        variant="code"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="secret-aws-region" variant="dialog-field">
                        {t(
                          'settings.project.secrets.placeholderAwsRegion',
                          'AWS region (optional)'
                        )}
                      </Label>
                      <Input
                        id="secret-aws-region"
                        value={awsRegion}
                        disabled={saving}
                        onChange={(e) => setAwsRegion(e.target.value)}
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
          ) : !opConnected ? (
            <div className="flex items-center justify-between gap-3 py-2">
              <p className="text-xs text-muted-foreground">
                {t(
                  'settings.project.secrets.opNotSetup',
                  "1Password isn't set up for this project."
                )}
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
          ) : (
            <div className="space-y-1.5">
              <Label htmlFor="secret-op-ref" variant="dialog-field">
                {t('settings.project.secrets.opRefLabelShort', 'Secret reference')}
              </Label>
              <Input
                id="secret-op-ref"
                value={primaryInput}
                autoFocus
                disabled={saving}
                onChange={(e) => setPrimaryInput(e.target.value)}
                onFocus={(e) => {
                  const len = e.currentTarget.value.length
                  e.currentTarget.setSelectionRange(len, len)
                }}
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
            </div>
          )}

          {errorText ? <DialogError>{errorText}</DialogError> : null}

          <DialogFooter>
            <DialogCancel variant="ghost" />
            <Button type="submit" size="sm" disabled={!canSave}>
              {t('common.save', 'Save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
