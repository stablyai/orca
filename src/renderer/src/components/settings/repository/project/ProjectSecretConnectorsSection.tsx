import { useState } from 'react'
import { Cloud, KeyRound } from 'lucide-react'
import type { Project, ProjectUpdateArgs } from '../../../../../../shared/project/project-types'
import { useTranslate } from '@/i18n/use-translate'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { ProjectAwsOidcCopyButton } from './ProjectAwsOidcCopyButton'

type ProjectSecretConnectorsSectionProps = {
  project: Project | null
  updateProject?: (
    projectId: string,
    updates: ProjectUpdateArgs['updates']
  ) => void | Promise<unknown>
  forceVisible?: boolean
}

type EditingConnector = 'aws' | 'onepassword' | null

export function ProjectSecretConnectorsSection({
  project,
  updateProject,
  forceVisible = false
}: ProjectSecretConnectorsSectionProps): React.JSX.Element | null {
  const t = useTranslate()
  const [editing, setEditing] = useState<EditingConnector>(null)
  const [awsRoleArn, setAwsRoleArn] = useState('')
  const [awsRegion, setAwsRegion] = useState('')
  const [awsLocalProfile, setAwsLocalProfile] = useState('')
  const [opVault, setOpVault] = useState('')
  const [opConnectHost, setOpConnectHost] = useState('')
  const [opAccount, setOpAccount] = useState('')
  const [errorText, setErrorText] = useState<string | null>(null)

  if (!project || !updateProject) {
    return null
  }

  const connectors = project.config?.secretConnectors
  const aws = connectors?.awsSecretsManager
  const onepassword = connectors?.onepassword

  const openAwsEditor = (): void => {
    if (editing === 'aws') {
      setEditing(null)
      setErrorText(null)
      return
    }
    setAwsRoleArn(aws?.roleArn ?? '')
    setAwsRegion(aws?.region ?? 'us-east-1')
    setAwsLocalProfile(aws?.localProfile ?? '')
    setErrorText(null)
    setEditing('aws')
  }
  const openOnePasswordEditor = (): void => {
    if (editing === 'onepassword') {
      setEditing(null)
      setErrorText(null)
      return
    }
    setOpVault(onepassword?.vault ?? '')
    setOpConnectHost(onepassword?.connectHost ?? '')
    setOpAccount(onepassword?.account ?? '')
    setErrorText(null)
    setEditing('onepassword')
  }
  const handleSaveAws = async (): Promise<void> => {
    const roleArn = awsRoleArn.trim()
    const region = awsRegion.trim()
    if (!region) {
      setErrorText(t('settings.project.connectors.awsRequired', 'Provide an AWS region.'))
      return
    }
    setErrorText(null)
    await updateProject(project.id, {
      config: {
        ...project.config,
        secretConnectors: {
          ...connectors,
          awsSecretsManager: {
            enabled: true,
            ...(roleArn ? { roleArn } : {}),
            region,
            ...(awsLocalProfile.trim() ? { localProfile: awsLocalProfile.trim() } : {})
          }
        }
      }
    })
    setEditing(null)
  }
  const handleDisconnectAws = async (): Promise<void> => {
    const nextConnectors = { ...connectors }
    delete nextConnectors.awsSecretsManager
    await updateProject(project.id, {
      config: {
        ...project.config,
        secretConnectors: nextConnectors
      }
    })
    setEditing(null)
  }
  const handleSaveOnePassword = async (): Promise<void> => {
    setErrorText(null)
    await updateProject(project.id, {
      config: {
        ...project.config,
        secretConnectors: {
          ...connectors,
          onepassword: {
            enabled: true,
            ...(opVault.trim() ? { vault: opVault.trim() } : {}),
            ...(opConnectHost.trim() ? { connectHost: opConnectHost.trim() } : {}),
            ...(opAccount.trim() ? { account: opAccount.trim() } : {})
          }
        }
      }
    })
    setEditing(null)
  }
  const handleDisconnectOnePassword = async (): Promise<void> => {
    const nextConnectors = { ...connectors }
    delete nextConnectors.onepassword
    await updateProject(project.id, {
      config: {
        ...project.config,
        secretConnectors: nextConnectors
      }
    })
    setEditing(null)
  }

  return (
    <SearchableSetting
      title={t('settings.project.connectors.title', 'Secret connectors (OIDC)')}
      description={t(
        'settings.project.connectors.description',
        'Connect external secret managers via OIDC — no static keys stored.'
      )}
      keywords={['oidc', 'connector', 'aws', 'secrets manager', '1password', 'iam', 'vault']}
      forceVisible={forceVisible}
    >
      <SettingsGroup
        title={t('settings.project.connectors.title', 'Secret connectors (OIDC)')}
        description={t(
          'settings.project.connectors.description',
          'Connect external secret managers via OIDC — no static keys stored.'
        )}
      >
        <div data-settings-row="" className="space-y-3 py-3.5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-muted/40 text-muted-foreground">
                <Cloud className="size-4" />
              </span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium text-foreground">
                    {t('settings.project.connectors.awsTitle', 'AWS Secrets Manager')}
                  </span>
                  {aws?.enabled ? (
                    <Badge variant="secondary">
                      {aws.roleArn
                        ? t('settings.project.connectors.connected', 'Configured')
                        : t('settings.project.connectors.localCliConnected', 'Local CLI')}
                    </Badge>
                  ) : (
                    <Badge variant="outline">
                      {t('settings.project.connectors.notConfigured', 'Not configured')}
                    </Badge>
                  )}
                </div>
                <p className="mt-0.5 truncate text-xs text-muted-foreground">
                  {aws?.enabled
                    ? [aws.region, aws.roleArn || aws.localProfile].filter(Boolean).join(' · ')
                    : t(
                        'settings.project.connectors.awsDesc',
                        'Fetch secrets via local aws CLI or an OIDC IAM role in cloud sandboxes.'
                      )}
                </p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button type="button" size="xs" variant="outline" onClick={openAwsEditor}>
                {editing === 'aws'
                  ? t('common.cancel', 'Cancel')
                  : aws?.enabled
                    ? t('settings.project.connectors.configure', 'Configure')
                    : t('settings.project.connectors.connect', 'Connect')}
              </Button>
            </div>
          </div>

          {editing === 'aws' ? (
            <div className="ml-11 space-y-3 rounded-lg border border-border bg-muted/30 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground">
                  {t(
                    'settings.project.connectors.awsAuthHint',
                    'Requires signed-in aws CLI locally. Add an OIDC IAM Role ARN for cloud sandboxes.'
                  )}
                </p>
                <ProjectAwsOidcCopyButton projectId={project.id} roleArn={awsRoleArn} />
              </div>
              <div className="space-y-1.5">
                <Label variant="dialog-field">
                  {t(
                    'settings.project.connectors.awsRoleArnLabel',
                    'OIDC IAM Role ARN (cloud sandboxes)'
                  )}
                </Label>
                <Input
                  value={awsRoleArn}
                  onChange={(e) => setAwsRoleArn(e.target.value)}
                  placeholder={t(
                    'settings.project.connectors.awsRoleArnPlaceholder',
                    'arn:aws:iam::123456789012:role/orca-secrets-reader'
                  )}
                />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1.5">
                  <Label variant="dialog-field">
                    {t('settings.project.connectors.awsRegionLabel', 'AWS region')}
                  </Label>
                  <Input
                    value={awsRegion}
                    onChange={(e) => setAwsRegion(e.target.value)}
                    placeholder={t('settings.project.connectors.awsRegionPlaceholder', 'us-east-1')}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label variant="dialog-field">
                    {t(
                      'settings.project.connectors.awsProfileLabel',
                      'Local AWS profile (optional)'
                    )}
                  </Label>
                  <Input
                    value={awsLocalProfile}
                    onChange={(e) => setAwsLocalProfile(e.target.value)}
                    placeholder={t('settings.project.connectors.awsProfilePlaceholder', 'default')}
                  />
                </div>
              </div>
              <div className="flex items-center justify-between gap-2">
                {aws?.enabled ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost-muted-destructive"
                    onClick={() => void handleDisconnectAws()}
                  >
                    {t('settings.project.connectors.disconnect', 'Disconnect')}
                  </Button>
                ) : (
                  <span />
                )}
                <Button type="button" size="sm" onClick={() => void handleSaveAws()}>
                  {t('common.save', 'Save')}
                </Button>
              </div>
            </div>
          ) : null}
        </div>

        <div data-settings-row="" className="space-y-3 py-3.5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-muted/40 text-muted-foreground">
                <KeyRound className="size-4" />
              </span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium text-foreground">
                    {t('settings.project.connectors.opTitle', '1Password')}
                  </span>
                  {onepassword?.enabled ? (
                    <Badge variant="secondary">
                      {onepassword.connectHost
                        ? t('settings.project.connectors.opConnectConfigured', 'Connect configured')
                        : t('settings.project.connectors.localCliConnected', 'Local CLI')}
                    </Badge>
                  ) : (
                    <Badge variant="outline">
                      {t('settings.project.connectors.notConfigured', 'Not configured')}
                    </Badge>
                  )}
                </div>
                <p className="mt-0.5 truncate text-xs text-muted-foreground">
                  {onepassword?.enabled
                    ? [
                        onepassword.vault ? `Vault: ${onepassword.vault}` : null,
                        onepassword.connectHost ||
                          t('settings.project.connectors.opCliMode', 'Service Account / CLI')
                      ]
                        .filter(Boolean)
                        .join(' · ')
                    : t(
                        'settings.project.connectors.opDesc',
                        'Resolve op:// secret references via OIDC Connect server or 1Password CLI.'
                      )}
                </p>
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button type="button" size="xs" variant="outline" onClick={openOnePasswordEditor}>
                {editing === 'onepassword'
                  ? t('common.cancel', 'Cancel')
                  : onepassword?.enabled
                    ? t('settings.project.connectors.configure', 'Configure')
                    : t('settings.project.connectors.connect', 'Connect')}
              </Button>
            </div>
          </div>

          {editing === 'onepassword' ? (
            <div className="ml-11 space-y-3 rounded-lg border border-border bg-muted/30 p-3">
              <p className="text-xs text-muted-foreground">
                {t(
                  'settings.project.connectors.opAuthHint',
                  'Requires signed-in 1Password CLI (op) locally. Add a Connect / OIDC host for cloud sandboxes.'
                )}
              </p>
              <div className="space-y-1.5">
                <Label variant="dialog-field">
                  {t(
                    'settings.project.connectors.opConnectHostLabel',
                    '1Password Connect / OIDC host URL (optional)'
                  )}
                </Label>
                <Input
                  value={opConnectHost}
                  onChange={(e) => setOpConnectHost(e.target.value)}
                  placeholder={t(
                    'settings.project.connectors.opConnectHostPlaceholder',
                    'https://connect.example.com'
                  )}
                />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1.5">
                  <Label variant="dialog-field">
                    {t('settings.project.connectors.opVaultLabel', 'Default vault (optional)')}
                  </Label>
                  <Input
                    value={opVault}
                    onChange={(e) => setOpVault(e.target.value)}
                    placeholder={t('settings.project.connectors.opVaultPlaceholder', 'Engineering')}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label variant="dialog-field">
                    {t(
                      'settings.project.connectors.opAccountLabel',
                      'Local CLI account (optional)'
                    )}
                  </Label>
                  <Input
                    value={opAccount}
                    onChange={(e) => setOpAccount(e.target.value)}
                    placeholder={t(
                      'settings.project.connectors.opAccountPlaceholder',
                      'my.1password.com'
                    )}
                  />
                </div>
              </div>
              <div className="flex items-center justify-between gap-2">
                {onepassword?.enabled ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost-muted-destructive"
                    onClick={() => void handleDisconnectOnePassword()}
                  >
                    {t('settings.project.connectors.disconnect', 'Disconnect')}
                  </Button>
                ) : (
                  <span />
                )}
                <Button type="button" size="sm" onClick={() => void handleSaveOnePassword()}>
                  {t('common.save', 'Save')}
                </Button>
              </div>
            </div>
          ) : null}
        </div>

        {errorText ? (
          <div data-settings-row="" className="py-3 text-2xs text-destructive">
            {errorText}
          </div>
        ) : null}
      </SettingsGroup>
    </SearchableSetting>
  )
}
