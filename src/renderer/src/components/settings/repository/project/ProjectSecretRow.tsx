import { CheckCircle2, Lock, MoreHorizontal, ShieldAlert, Terminal } from 'lucide-react'
import type { ProjectSecretConnectorsConfig } from '../../../../../../shared/project/project-config-types'
import type {
  ProjectSecretBindingSummary,
  ProjectSecretCheckEntry
} from '../../../../../../shared/project/secrets/project-secret-types'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '../../../ui/dropdown-menu'
import { SettingsBadge } from '../../form-controls/SettingsFormControls'
import { ProjectKeyValueRow } from './ProjectKeyValueRow'
import { AwsBrandIcon, InfisicalProviderIcon, OnePasswordBrandIcon } from './SecretProviderIcons'

type ProjectSecretRowProps = {
  name: string
  summary?: ProjectSecretBindingSummary
  readiness?: ProjectSecretCheckEntry
  hasChecked: boolean
  isYamlDeclared: boolean
  isRemoteHost: boolean
  activeHostLabel: string
  hostUnsupported?: boolean
  connectors?: ProjectSecretConnectorsConfig
  onEdit: () => void
  onClearValue: () => void
  onRemoveSecret: () => void
}

export function ProjectSecretRow({
  name,
  summary,
  readiness,
  hasChecked,
  isYamlDeclared,
  isRemoteHost,
  activeHostLabel,
  hostUnsupported = false,
  connectors,
  onEdit,
  onClearValue,
  onRemoveSecret
}: ProjectSecretRowProps): React.JSX.Element {
  const t = useTranslate()
  const readinessError = (() => {
    const error = readiness?.error
    if (readiness?.providerKind !== 'infisical' || !error) {
      return error
    }
    if (error.includes('Windows account')) {
      return t(
        'settings.project.infisical.externalWindowsLogin',
        'Check that this Windows account can access the selected Infisical profile and its vault. Run infisical login on {{host}}, then check again.',
        { host: activeHostLabel }
      )
    }
    if (error.includes('infisical login')) {
      return t(
        'settings.project.infisical.externalLogin',
        'Check the selected profile and run infisical login on {{host}}, then check again.',
        { host: activeHostLabel }
      )
    }
    if (
      error ===
      'The Infisical project configuration changed. Select authentication again on this host.'
    ) {
      return t(
        'settings.project.infisical.authChanged',
        'The connector changed. Confirm authentication again for this host.'
      )
    }
    if (error === 'Select an Infisical authentication method in Project Settings for this host.') {
      return t(
        'settings.project.infisical.authUnconfigured',
        'Select an Infisical authentication method in Project Settings for this host.'
      )
    }
    return error
  })()

  return (
    <ProjectKeyValueRow
      label={
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-mono text-sm text-foreground" title={name}>
            {name}
          </span>
          {isYamlDeclared ? (
            <SettingsBadge tone="muted">
              {t('settings.project.secrets.yamlSourceBadge', 'orca.yaml')}
            </SettingsBadge>
          ) : null}
        </div>
      }
      value={
        <ProjectSecretSource
          summary={summary}
          connectors={connectors}
          isRemoteHost={isRemoteHost}
          activeHostLabel={activeHostLabel}
        />
      }
      actions={
        <>
          {hasChecked ? (
            <span className="flex w-20 shrink-0 items-center gap-1 text-xs">
              {readiness?.status === 'resolved' ? (
                <>
                  <CheckCircle2 className="size-3.5 shrink-0 text-status-success" />
                  <span className="text-muted-foreground">
                    {t('settings.project.secrets.statusReady', 'Ready')}
                  </span>
                </>
              ) : readiness ? (
                <>
                  <ShieldAlert className="size-3.5 shrink-0 text-destructive" />
                  <span className="text-destructive">
                    {t('settings.project.secrets.statusFailed', 'Failed')}
                  </span>
                </>
              ) : null}
            </span>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant={summary ? 'ghost' : 'outline'}
            disabled={hostUnsupported}
            onClick={onEdit}
          >
            {summary
              ? t('settings.project.env.edit', 'Edit')
              : t('settings.project.secrets.setValue', 'Set value')}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost-muted"
                aria-label={t('settings.project.secrets.moreActions', 'Secret actions')}
              >
                <MoreHorizontal className="size-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {summary ? (
                <DropdownMenuItem disabled={hostUnsupported} onSelect={onClearValue}>
                  {t('settings.project.secrets.clearValue', 'Clear value')}
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem
                variant="destructive"
                disabled={isYamlDeclared}
                onSelect={onRemoveSecret}
              >
                <div className="flex flex-col">
                  <span>{t('settings.project.secrets.removeSecret', 'Remove secret')}</span>
                  {isYamlDeclared ? (
                    <span className="text-2xs text-muted-foreground">
                      {t('settings.project.secrets.declaredInYaml', 'Declared in orca.yaml')}
                    </span>
                  ) : null}
                </div>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      }
      below={
        readiness && readiness.status !== 'resolved' && readinessError ? (
          <p title={readinessError} className="line-clamp-2 text-xs text-destructive">
            {readinessError}
          </p>
        ) : null
      }
    />
  )
}

function ProjectSecretSource({
  summary,
  connectors,
  isRemoteHost,
  activeHostLabel
}: Pick<ProjectSecretRowProps, 'summary' | 'connectors' | 'isRemoteHost' | 'activeHostLabel'>) {
  const t = useTranslate()

  if (!summary) {
    return (
      <span className="text-xs text-muted-foreground">
        {t('settings.project.secrets.notSet', 'Not set')}
      </span>
    )
  }
  if (summary.kind === 'host-vault') {
    return (
      <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <Lock className="size-3.5 shrink-0 opacity-70" />
        <span className="truncate">
          {isRemoteHost
            ? t('settings.project.secrets.savedOnHost', 'Saved on {{host}}', {
                host: activeHostLabel
              })
            : t('settings.project.secrets.savedOnThisDevice', 'Saved on this device')}
        </span>
      </span>
    )
  }
  if (summary.kind === 'host-env') {
    const refText = summary.referenceDisplay || ''
    return (
      <span
        className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
        title={refText || undefined}
      >
        <Terminal className="size-3.5 shrink-0 opacity-70" />
        <span className="truncate">
          {t('settings.project.secrets.hostEnvPrefix', 'Host env')}
          {refText ? (
            <>
              {' · '}
              <span className="font-mono">{refText}</span>
            </>
          ) : null}
        </span>
      </span>
    )
  }
  const source =
    summary.kind === 'infisical'
      ? {
          connected: connectors?.infisical?.enabled,
          name: t('settings.project.infisical.title', 'Infisical'),
          icon: <InfisicalProviderIcon className="size-3.5 opacity-85" />
        }
      : summary.kind === 'aws-secrets-manager'
        ? {
            connected: connectors?.awsSecretsManager?.enabled,
            name: 'AWS',
            icon: <AwsBrandIcon className="h-3.5 w-5 opacity-85" />
          }
        : {
            connected: connectors?.onepassword?.enabled,
            name: '1Password',
            icon: <OnePasswordBrandIcon className="size-4 opacity-85" />
          }
  const refText =
    summary.kind === 'infisical'
      ? [
          summary.infisicalReference.secretKey,
          summary.infisicalReference.environment,
          summary.infisicalReference.path
        ]
          .filter(Boolean)
          .join(' · ')
      : summary.referenceDisplay
  return (
    <span
      className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
      title={refText || undefined}
    >
      {source.icon}
      <span className="truncate">
        {source.name}
        {refText ? (
          <>
            {' · '}
            <span className="font-mono">{refText}</span>
          </>
        ) : null}
      </span>
      {!source.connected ? (
        <SettingsBadge tone="muted">
          {t('settings.project.secrets.providerDisconnected', 'Disconnected')}
        </SettingsBadge>
      ) : null}
    </span>
  )
}
