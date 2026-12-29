import { useState } from 'react'
import { Shield } from 'lucide-react'
import type {
  Project,
  ProjectAwsSecretsManagerConnector,
  ProjectOnePasswordConnector,
  ProjectSecretConnectorsConfig,
  ProjectUpdateArgs
} from '../../../../../../shared/project/project-types'
import { extractAwsRoleName } from '../../../../../../shared/project/cloud/aws-secrets-permissions-policy'
import type { ProjectInfisicalConnector } from '#shared/project/project-config-types'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { Button } from '../../../ui/button'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { searchKeywords } from '../../search/settings-search-keywords'
import { ProjectAwsProviderDialog } from './ProjectAwsProviderDialog'
import { ProjectInfisicalProviderDialog } from './ProjectInfisicalProviderDialog'
import { ProjectKeyValueRow } from './ProjectKeyValueRow'
import { ProjectOnePasswordProviderDialog } from './ProjectOnePasswordProviderDialog'
import { AwsBrandIcon, InfisicalProviderIcon, OnePasswordBrandIcon } from './SecretProviderIcons'

export type SecretProviderDialogKind = 'aws' | 'onepassword' | 'infisical' | null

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
  const infisical = connectors?.infisical

  const saveFailed = t(
    'settings.project.connectors.saveFailed',
    'Could not save provider settings. Try again.'
  )
  const disconnectFailed = t(
    'settings.project.connectors.disconnectFailed',
    'Could not disconnect provider. Try again.'
  )

  const persistConnectors = async (
    change: (connectors: ProjectSecretConnectorsConfig) => ProjectSecretConnectorsConfig,
    failureMessage: string
  ): Promise<void> => {
    const config = (
      useAppStore.getState().projects.find((entry) => entry.id === project.id) ?? project
    ).config
    const updated = await updateProject(project.id, {
      config: {
        ...config,
        secretConnectors: change(config?.secretConnectors ?? {})
      }
    })
    if (updated === false) {
      throw new Error(failureMessage)
    }
    setOpenProvider(null)
  }

  const handleSaveAws = (config: ProjectAwsSecretsManagerConnector): Promise<void> =>
    persistConnectors((current) => ({ ...current, awsSecretsManager: config }), saveFailed)

  const disconnect = (provider: keyof ProjectSecretConnectorsConfig): Promise<void> =>
    persistConnectors((current) => {
      const next = { ...current }
      delete next[provider]
      return next
    }, disconnectFailed)

  const handleSaveOnePassword = (config: ProjectOnePasswordConnector): Promise<void> =>
    persistConnectors((current) => ({ ...current, onepassword: config }), saveFailed)

  const handleSaveInfisical = (config: ProjectInfisicalConnector): Promise<void> =>
    persistConnectors((current) => ({ ...current, infisical: config }), saveFailed)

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
          [
            'settings.project.search.connector',
            'connector',
            { aliases: ['oidc', 'aws', '1password', 'infisical', 'iam'] }
          ],
          ['auto.components.settings.accounts.search.9f70aa706c', 'provider'],
          ['settings.project.search.secretsManager', 'secrets manager'],
          ['settings.browser.passwords.searchKeywords.vault', 'vault']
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
                <InfisicalProviderIcon className="text-foreground/85" />
              </span>
              {t('settings.project.infisical.title', 'Infisical')}
            </span>
          }
          value={
            infisical?.enabled ? (
              <div className="min-w-0 space-y-0.5 font-mono text-xs text-muted-foreground">
                <div className="truncate" title={infisical.infisicalProjectId}>
                  {infisical.infisicalProjectId}
                </div>
                <div className="truncate" title={`${infisical.environment} · ${infisical.path}`}>
                  {infisical.environment} · {infisical.path}
                </div>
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
              variant={infisical?.enabled ? 'ghost' : 'outline'}
              onClick={() => setOpenProvider('infisical')}
            >
              {infisical?.enabled
                ? t('settings.project.connectors.manage', 'Manage')
                : t('settings.project.connectors.setUp', 'Set up')}
            </Button>
          }
        />
      </SettingsGroup>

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
          onDisconnect={() => disconnect('awsSecretsManager')}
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
          onDisconnect={() => disconnect('onepassword')}
        />
      ) : null}
      {openProvider === 'infisical' ? (
        <ProjectInfisicalProviderDialog
          key={`${project.id}:infisical`}
          initialConfig={infisical}
          onOpenChange={(next) => {
            if (!next) {
              setOpenProvider(null)
            }
          }}
          onSave={handleSaveInfisical}
          onDisconnect={() => disconnect('infisical')}
        />
      ) : null}
    </SearchableSetting>
  )
}
