import {
  CheckCircle2,
  Lock,
  MoreHorizontal,
  ShieldAlert,
  ShieldCheck,
  Terminal
} from 'lucide-react'
import type {
  ProjectSecretAgentExposure,
  ProjectSecretConnectorsConfig
} from '../../../../../../shared/project/project-config-types'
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
import { AwsBrandIcon, OnePasswordBrandIcon } from './SecretProviderIcons'

type ProjectSecretRowProps = {
  name: string
  summary?: ProjectSecretBindingSummary
  readiness?: ProjectSecretCheckEntry
  hasChecked: boolean
  isYamlDeclared: boolean
  agentExposure?: ProjectSecretAgentExposure
  pathScope?: string
  isRemoteHost: boolean
  activeHostLabel: string
  connectors?: ProjectSecretConnectorsConfig
  onEdit: () => void
  onToggleAgentExposure?: () => void
  onClearValue: () => void
  onRemoveSecret: () => void
}

export function ProjectSecretRow({
  name,
  summary,
  readiness,
  hasChecked,
  isYamlDeclared,
  agentExposure = 'direct',
  pathScope,
  isRemoteHost,
  activeHostLabel,
  connectors,
  onEdit,
  onToggleAgentExposure,
  onClearValue,
  onRemoveSecret
}: ProjectSecretRowProps): React.JSX.Element {
  const t = useTranslate()

  const sourceCell = (() => {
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
    const isAws = summary.kind === 'aws-secrets-manager'
    const isDisconnected = isAws
      ? !connectors?.awsSecretsManager?.enabled
      : !connectors?.onepassword?.enabled
    const prefix = isAws ? 'AWS' : '1Password'
    const refText = summary.referenceDisplay || ''
    return (
      <span
        className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
        title={refText || undefined}
      >
        {isAws ? (
          <AwsBrandIcon className="h-3.5 w-5 opacity-85" />
        ) : (
          <OnePasswordBrandIcon className="size-4 opacity-85" />
        )}
        <span className="truncate">
          {prefix}
          {refText ? (
            <>
              {' · '}
              <span className="font-mono">{refText}</span>
            </>
          ) : null}
        </span>
        {isDisconnected ? (
          <SettingsBadge tone="muted">
            {t('settings.project.secrets.providerDisconnected', 'Disconnected')}
          </SettingsBadge>
        ) : null}
      </span>
    )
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
          {agentExposure === 'sealed' ? (
            <SettingsBadge tone="muted">
              <ShieldCheck className="mr-1 inline size-3" />
              {t('settings.project.secrets.sealedBadge', 'Shielded from agents')}
            </SettingsBadge>
          ) : null}
          {pathScope ? (
            <SettingsBadge tone="muted">
              {t('settings.project.secrets.folderScopeBadge', 'folder: {{path}}', {
                path: pathScope
              })}
            </SettingsBadge>
          ) : null}
        </div>
      }
      value={sourceCell}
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
          <Button type="button" size="xs" variant={summary ? 'ghost' : 'outline'} onClick={onEdit}>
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
              {onToggleAgentExposure ? (
                <DropdownMenuItem onSelect={onToggleAgentExposure}>
                  {agentExposure === 'sealed'
                    ? t('settings.project.secrets.allowInAgentEnv', 'Allow in agent env')
                    : t('settings.project.secrets.shieldFromAgents', 'Shield from agents')}
                </DropdownMenuItem>
              ) : null}
              {summary ? (
                <DropdownMenuItem onSelect={onClearValue}>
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
        readiness && readiness.status !== 'resolved' && readiness.error ? (
          <p title={readiness.error} className="line-clamp-2 text-xs text-destructive">
            {readiness.error}
          </p>
        ) : null
      }
    />
  )
}
