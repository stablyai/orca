// The project's secrets as Orca Cloud holds them: names, whether the project has a value, and which
// scope a workspace would use. Values are write-only: typed once, sent, then dropped from state.
import { useState } from 'react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { Button } from '../../../../ui/button'
import { Input } from '../../../../ui/input'
import { InlineError } from '../../../../ui/inline-error'
import { SettingsBadge } from '../../../form-controls/SettingsFormControls'
import { SettingsGroup } from '../../../section-layout/SettingsGroup'
import { ProjectKeyValueRow } from '../ProjectKeyValueRow'
import type {
  CloudProjectVariable,
  OrcaCloudProjectVariables
} from '../../../../../../../shared/hosted-sandbox/cloud-project-api'
import type { OrcaCloudProjectHost } from './use-orca-cloud-project'

function scopeLabel(scope: CloudProjectVariable['workspace'], t: Translate): string {
  switch (scope) {
    case 'project':
      return t('settings.project.orcaCloud.scope.project', 'Project')
    case 'personal':
      return t('settings.project.orcaCloud.scope.personal', 'Personal')
    case 'thread':
      return t('settings.project.orcaCloud.scope.thread', 'This workspace')
    case 'repo':
      return t('settings.project.orcaCloud.scope.repo', 'Repository')
    case 'org':
      return t('settings.project.orcaCloud.scope.org', 'Shared')
    case null:
      return t('settings.project.orcaCloud.scope.none', 'Not set')
  }
}

function VariableRow({
  variable,
  canWrite,
  host
}: {
  variable: CloudProjectVariable
  canWrite: boolean
  host: OrcaCloudProjectHost
}): React.JSX.Element {
  const t = useTranslate()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [rowError, setRowError] = useState<string | null>(null)
  const saving = host.busy === `set:${variable.name}`
  const removing = host.busy === `remove:${variable.name}`
  const close = (): void => {
    setEditing(false)
    setDraft('')
  }
  const save = async (): Promise<void> => {
    const value = draft
    // Never kept beyond the call, success or not.
    setDraft('')
    const failed = await host.setVariable(variable.name, value)
    setRowError(failed?.message ?? null)
    if (!failed) {
      setEditing(false)
    }
  }
  return (
    <ProjectKeyValueRow
      label={
        <span className="truncate font-mono text-sm text-foreground" title={variable.name}>
          {variable.name}
        </span>
      }
      value={
        <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <SettingsBadge tone={variable.has.project ? 'accent' : 'muted'}>
            {variable.has.project
              ? t('settings.project.orcaCloud.hasValue', 'Has a value')
              : t('settings.project.orcaCloud.noValue', 'No project value')}
          </SettingsBadge>
          <span className="truncate">
            {t('settings.project.orcaCloud.workspaceUses', 'Workspaces use: {{scope}}', {
              scope: scopeLabel(variable.workspace, t)
            })}
          </span>
        </span>
      }
      actions={
        canWrite && !editing ? (
          <>
            <Button
              type="button"
              size="xs"
              variant={variable.has.project ? 'ghost' : 'outline'}
              onClick={() => {
                setEditing(true)
                setRowError(null)
              }}
            >
              {variable.has.project
                ? t('settings.project.orcaCloud.replaceValue', 'Replace value')
                : t('settings.project.orcaCloud.setValue', 'Set value')}
            </Button>
            {variable.has.project ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={removing}
                onClick={() => void host.removeVariable(variable.name)}
              >
                {t('settings.project.orcaCloud.removeValue', 'Remove value')}
              </Button>
            ) : null}
          </>
        ) : null
      }
      below={
        editing ? (
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              void save()
            }}
          >
            <Input
              type="password"
              autoComplete="off"
              spellCheck={false}
              autoFocus
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder={t('settings.project.orcaCloud.valuePlaceholder', 'Value')}
              aria-label={t('settings.project.orcaCloud.valueFor', 'Value for {{name}}', {
                name: variable.name
              })}
              variant="code"
              className="h-7 flex-1"
            />
            <Button type="submit" size="xs" disabled={saving || draft.length === 0}>
              {t('common.save', 'Save')}
            </Button>
            <Button type="button" size="xs" variant="ghost" onClick={close}>
              {t('common.cancel', 'Cancel')}
            </Button>
          </form>
        ) : rowError ? (
          <InlineError title={rowError} layout="line" />
        ) : null
      }
    />
  )
}

export function OrcaCloudProjectVariables({
  variables,
  host
}: {
  variables: OrcaCloudProjectVariables
  host: OrcaCloudProjectHost
}): React.JSX.Element {
  const t = useTranslate()
  const declared = variables.variables.filter((variable) => variable.declared)
  return (
    <SettingsGroup
      title={t('settings.project.orcaCloud.secretsTitle', 'Secrets in Orca Cloud')}
      description={t(
        'settings.project.orcaCloud.secretsDescription',
        'Values are write-only. Orca sends them to Orca Cloud and never shows them again.'
      )}
    >
      {declared.length === 0 ? (
        <div data-settings-row="" className="py-4 text-sm text-muted-foreground">
          {t(
            'settings.project.orcaCloud.noSecrets',
            'No secrets declared. Add them in Secrets & environment.'
          )}
        </div>
      ) : (
        declared.map((variable) => (
          <VariableRow
            key={variable.name}
            variable={variable}
            canWrite={variables.canWriteProject}
            host={host}
          />
        ))
      )}
    </SettingsGroup>
  )
}
