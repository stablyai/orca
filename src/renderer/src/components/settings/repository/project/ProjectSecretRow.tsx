import { CheckCircle2, MoreHorizontal, ShieldAlert } from 'lucide-react'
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

type ProjectSecretRowProps = {
  name: string
  summary?: ProjectSecretBindingSummary
  readiness?: ProjectSecretCheckEntry
  hasChecked: boolean
  isYamlDeclared: boolean
  isRemoteHost: boolean
  activeHostLabel: string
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
  onEdit,
  onClearValue,
  onRemoveSecret
}: ProjectSecretRowProps): React.JSX.Element {
  const t = useTranslate()

  const sourceCell = (() => {
    if (readiness && readiness.status !== 'resolved' && readiness.error) {
      return <p className="line-clamp-2 text-xs text-destructive">{readiness.error}</p>
    }
    if (!summary) {
      return (
        <span className="text-xs text-muted-foreground">
          {t('settings.project.secrets.notSet', 'Not set')}
        </span>
      )
    }
    if (summary.kind === 'host-vault') {
      return (
        <span className="block truncate text-xs text-muted-foreground">
          {isRemoteHost
            ? t('settings.project.secrets.savedOnHost', 'Saved on {{host}}', {
                host: activeHostLabel
              })
            : t('settings.project.secrets.savedOnThisDevice', 'Saved on this device')}
        </span>
      )
    }
    const prefix = summary.kind === 'aws-secrets-manager' ? 'AWS' : '1Password'
    const refText = summary.referenceDisplay || ''
    return (
      <span className="block truncate text-xs text-muted-foreground" title={refText || undefined}>
        {prefix}
        {refText ? (
          <>
            {' · '}
            <span className="font-mono">{refText}</span>
          </>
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
    />
  )
}
