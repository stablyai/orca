import { useState } from 'react'
import { Shield } from 'lucide-react'
import type {
  Project,
  ProjectAwsSecretsManagerConnector,
  ProjectOnePasswordConnector,
  ProjectUpdateArgs
} from '../../../../../../shared/project/project-types'
import { extractAwsRoleName } from '../../../../../../shared/project/cloud/aws-secrets-permissions-policy'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { searchKeywords } from '../../search/settings-search-keywords'
import { ProjectAwsProviderDialog } from './ProjectAwsProviderDialog'
import { ProjectProtonPassProviderDialog } from './ProjectProtonPassProviderDialog'
import { ProjectKeyValueRow } from './ProjectKeyValueRow'
import { ProjectOnePasswordProviderDialog } from './ProjectOnePasswordProviderDialog'
import { AwsBrandIcon, OnePasswordBrandIcon, ProtonPassBrandIcon } from './SecretProviderIcons'

export type SecretProviderDialogKind = 'aws' | 'onepassword' | 'proton-pass' | null

type ProjectSecretConnectorsSectionProps = {
  project: Project | null
  updateProject?: (
    projectId: string,
    updates: ProjectUpdateArgs['updates']
  ) => void | Promise<unknown>
  openProvider?: SecretProviderDialogKind
  onOpenProviderChange?: (provider: SecretProviderDialogKind) => void
  forceVisible?: boolean
}

export function ProjectSecretConnectorsSection({
  project,
  updateProject,
  openProvider: controlledOpenProvider,
  onOpenProviderChange,
  forceVisible = false
}: ProjectSecretConnectorsSectionProps): React.JSX.Element | null {
  const t = useTranslate()
  const [uncontrolledOpenProvider, setUncontrolledOpenProvider] =
    useState<SecretProviderDialogKind>(null)

  const openProvider =
    controlledOpenProvider !== undefined ? controlledOpenProvider : uncontrolledOpenProvider
  const setOpenProvider = (next: SecretProviderDialogKind): void => {
    setUncontrolledOpenProvider(next)
    onOpenProviderChange?.(next)
  }

  if (!project || !updateProject) {
    return null
  }

  const connectors = project.config?.secretConnectors
  const aws = connectors?.awsSecretsManager
  const onepassword = connectors?.onepassword
  const protonEnabled = connectors?.protonPass?.enabled === true

  const handleSaveAws = async (config: ProjectAwsSecretsManagerConnector): Promise<void> => {
    await updateProject(project.id, {
      config: {
        ...project.config,
        secretConnectors: {
          ...connectors,
          awsSecretsManager: config
        }
      }
    })
    setOpenProvider(null)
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
    setOpenProvider(null)
  }

  const handleSaveOnePassword = async (config: ProjectOnePasswordConnector): Promise<void> => {
    await updateProject(project.id, {
      config: {
        ...project.config,
        secretConnectors: {
          ...connectors,
          onepassword: config
        }
      }
    })
    setOpenProvider(null)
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
    setOpenProvider(null)
  }

  const sectionTitle = t('settings.project.connectors.providersTitle', 'Secret providers')
  const sectionDescription = t(
    'settings.project.connectors.providersDesc',
    'Fetch secrets from a manager instead of saving values in Orca.'
  )
  const awsRoleName = extractAwsRoleName(aws?.roleArn)

  return (
    <SearchableSetting
      title={sectionTitle}
      description={sectionDescription}
      keywords={searchKeywords(
        [
          {
            key: 'settings.project.search.connector',
            fallback: 'connector',
            aliases: ['oidc', 'aws', '1password', 'proton pass', 'pass-cli', 'iam']
          },
          { key: 'auto.components.settings.accounts.search.9f70aa706c', fallback: 'provider' },
          { key: 'settings.project.search.secretsManager', fallback: 'secrets manager' },
          { key: 'settings.browser.passwords.searchKeywords.vault', fallback: 'vault' }
        ],
        t
      )}
      forceVisible={forceVisible}
    >
      <SettingsGroup
        title={
          <span className="inline-flex items-center gap-2">
            <Shield className="size-4 text-muted-foreground" />
            {sectionTitle}
          </span>
        }
        description={sectionDescription}
      >
        <ProjectKeyValueRow
          label={
            <span className="flex min-w-0 items-center gap-2.5 text-sm font-medium text-foreground">
              <span className="flex w-6 shrink-0 items-center justify-center">
                <AwsBrandIcon className="h-4 w-6 text-foreground/85" />
              </span>
              <span className="wrap-anywhere">
                {t('settings.project.connectors.awsTitle', 'AWS Secrets Manager')}
              </span>
            </span>
          }
          value={
            aws?.enabled ? (
              <div className="min-w-0 space-y-0.5 text-xs text-muted-foreground">
                <div className="truncate">
                  {t('settings.project.secrets.localHost', 'This device')}
                  {aws.region ? (
                    <>
                      {' · '}
                      <span className="font-mono">{aws.region}</span>
                    </>
                  ) : null}
                  {aws.localProfile ? (
                    <>
                      {' · '}
                      <span className="font-mono">{aws.localProfile}</span>
                    </>
                  ) : null}
                </div>
                {aws.roleArn ? (
                  <div className="truncate" title={aws.roleArn}>
                    {t('settings.project.connectors.cloudSandboxesRole', 'Cloud sandboxes: role')}{' '}
                    <span className="font-mono">{awsRoleName || aws.roleArn}</span>
                  </div>
                ) : null}
              </div>
            ) : (
              <span className="text-xs text-muted-foreground">
                {t('settings.project.connectors.notSetUp', 'Not set up')}
              </span>
            )
          }
          actions={
            <Button
              type="button"
              size="xs"
              variant={aws?.enabled ? 'ghost' : 'outline'}
              onClick={() => setOpenProvider('aws')}
            >
              {aws?.enabled
                ? t('settings.project.connectors.manage', 'Manage')
                : t('settings.project.connectors.setUp', 'Set up')}
            </Button>
          }
        />

        <ProjectKeyValueRow
          label={
            <span className="flex min-w-0 items-center gap-2.5 text-sm font-medium text-foreground">
              <span className="flex w-6 shrink-0 items-center justify-center">
                <OnePasswordBrandIcon className="size-4.5 text-foreground/85" />
              </span>
              <span className="wrap-anywhere">
                {t('settings.project.connectors.opTitle', '1Password')}
              </span>
            </span>
          }
          value={
            onepassword?.enabled ? (
              <div className="min-w-0 space-y-0.5 text-xs text-muted-foreground">
                <div className="truncate">
                  {t('settings.project.secrets.localHost', 'This device')}
                  {onepassword.vault ? (
                    <>
                      {' · '}
                      <span>{onepassword.vault}</span>
                    </>
                  ) : null}
                  {onepassword.account ? (
                    <>
                      {' · '}
                      <span className="font-mono">{onepassword.account}</span>
                    </>
                  ) : null}
                </div>
                {onepassword.connectHost ? (
                  <div className="truncate" title={onepassword.connectHost}>
                    {t('settings.project.connectors.cloudSandboxesConnect', 'Cloud sandboxes:')}{' '}
                    <span className="font-mono">{onepassword.connectHost}</span>
                  </div>
                ) : null}
              </div>
            ) : (
              <span className="text-xs text-muted-foreground">
                {t('settings.project.connectors.notSetUp', 'Not set up')}
              </span>
            )
          }
          actions={
            <Button
              type="button"
              size="xs"
              variant={onepassword?.enabled ? 'ghost' : 'outline'}
              onClick={() => setOpenProvider('onepassword')}
            >
              {onepassword?.enabled
                ? t('settings.project.connectors.manage', 'Manage')
                : t('settings.project.connectors.setUp', 'Set up')}
            </Button>
          }
        />

        <ProjectKeyValueRow
          label={
            <span className="flex min-w-0 items-center gap-2.5 text-sm font-medium text-foreground">
              <span className="flex w-6 shrink-0 items-center justify-center">
                <ProtonPassBrandIcon className="size-4.5 text-foreground/85" />
              </span>
              <span className="wrap-anywhere">
                {t('settings.project.connectors.protonTitle', 'Proton Pass')}
              </span>
            </span>
          }
          value={
            <span className="text-xs text-muted-foreground">
              {protonEnabled
                ? t('settings.project.connectors.protonEnabled', 'Enabled for this project')
                : t('settings.project.connectors.notSetUp', 'Not set up')}
            </span>
          }
          actions={
            <Button
              type="button"
              size="xs"
              variant={protonEnabled ? 'ghost' : 'outline'}
              onClick={() => setOpenProvider('proton-pass')}
            >
              {protonEnabled
                ? t('settings.project.connectors.manage', 'Manage')
                : t('settings.project.connectors.setUp', 'Set up')}
              <span className="sr-only">
                {t('settings.project.connectors.protonTitle', 'Proton Pass')}
              </span>
            </Button>
          }
        />
      </SettingsGroup>

      {openProvider === 'proton-pass' ? (
        <ProjectProtonPassProviderDialog
          key={project.id}
          enabled={protonEnabled}
          onClose={() => setOpenProvider(null)}
          onChange={async (enabled) => {
            const secretConnectors = { ...connectors }
            if (enabled) {
              secretConnectors.protonPass = { enabled: true }
            } else {
              delete secretConnectors.protonPass
            }
            return updateProject(project.id, {
              config: { ...project.config, secretConnectors },
              ...(enabled ? { enableProtonPass: true } : {})
            })
          }}
        />
      ) : null}

      {openProvider === 'aws' ? (
        <ProjectAwsProviderDialog
          key={`${project.id}:aws`}
          open
          initialConfig={aws}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) {
              setOpenProvider(null)
            }
          }}
          onSave={handleSaveAws}
          onDisconnect={handleDisconnectAws}
        />
      ) : null}

      {openProvider === 'onepassword' ? (
        <ProjectOnePasswordProviderDialog
          key={`${project.id}:onepassword`}
          open
          initialConfig={onepassword}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) {
              setOpenProvider(null)
            }
          }}
          onSave={handleSaveOnePassword}
          onDisconnect={handleDisconnectOnePassword}
        />
      ) : null}
    </SearchableSetting>
  )
}
